import { currentStep, type EditStep } from '@/editor/domain/edit_history'
import { createDocId } from '@/editor/domain/ids'
import { openEditorDB } from './db'
import {
	restoreSession,
	sessionCursor,
	sessionHeader,
	sessionRecord,
	type EditSession,
	type PhotoFile,
} from './edit_session'

// The old single-photo key becomes a small pointer. Everything else lives in
// a photo-specific namespace, separate from the general document repository.
const slot = 'tritonize.current'
const prefix = 'tritonize.photo.'
const pendingKey = 'tritonize.pending.v1'
const stores = ['sessions', 'nodes', 'assets']
type Header = ReturnType<typeof sessionHeader>
type Saved = Header & { docId: string; preview?: string; openedAt?: number }
type Pointer = { revision: string; key?: string | null; disabled?: true }
type Asset = { sourceId: string; file: PhotoFile }
type Snapshot = {
	header: Saved | undefined
	steps: unknown[]
	asset: Asset | undefined
}

export interface RecentPhoto {
	key: string
	revision: string
	name: string
	sample: boolean
	width: number
	height: number
	edits: number
	openedAt: number
	preview: string | undefined
}

function filePrefix(file: PhotoFile | null) {
	return prefix + (file ? file.bytes.byteLength : 'sample') + '.'
}

export function photoKey({
	file,
	history,
}: Pick<EditSession, 'file' | 'history'>) {
	return filePrefix(file) + history.graph.document.id
}

function withPrefix(value: string) {
	return IDBKeyRange.bound(value, value + '\uffff')
}

function result<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result)
		request.onerror = () => reject(request.error)
	})
}

function erase(tx: IDBTransaction, key: string) {
	// The empty array sorts above every string node id.
	tx.objectStore('nodes').delete(IDBKeyRange.bound([key], [key, []]))
	tx.objectStore('assets').delete(key)
	tx.objectStore('sessions').delete(key)
}

export class SessionConflict extends Error {}

export class SessionStore {
	needsPreview = false
	private revision: string | undefined
	private versions = new Map<string, string>()
	private active: string | null = null
	private savedCount = 0
	private disabled = false
	private pending = new Map<
		string,
		{ key: string; session: EditSession | null }
	>()
	private checkpointRevision: string | undefined
	private constructor(private db: IDBDatabase) {}

	get enabled() {
		return !this.disabled
	}

	static async open() {
		const db = await openEditorDB()
		db.onversionchange = () => db.close()
		return new SessionStore(db)
	}

	close() {
		this.db.close()
	}

	// Only read the headers and their small previews for the picker. Neither
	// the originals nor any brush paths are needed to browse the library.
	async recent(): Promise<RecentPhoto[]> {
		const sessions = this.db.transaction('sessions').objectStore('sessions')
		const saved: Saved[] = await result(sessions.getAll(withPrefix(prefix)))
		return saved
			.map(
				({
					docId,
					revision,
					name,
					sample,
					document,
					count,
					openedAt,
					preview,
				}) => ({
					key: docId,
					revision,
					name,
					sample,
					width: document.width,
					height: document.height,
					edits: count - 1,
					openedAt: openedAt ?? document.updatedAt,
					preview,
				})
			)
			.sort((a, b) => b.openedAt - a.openedAt)
	}

	// File size is an inexpensive index, never an identity. Compare every
	// byte of same-size candidates, including on offline and non-HTTPS pages.
	async find(file: PhotoFile | null): Promise<string | undefined> {
		const sessions = this.db.transaction('sessions').objectStore('sessions')
		const keys = await result(
			sessions.getAllKeys(withPrefix(filePrefix(file)))
		)
		for (const key of keys) {
			if (typeof key !== 'string') continue
			if (!file) return key
			const assets = this.db.transaction('assets').objectStore('assets')
			const asset: Asset | undefined = await result(assets.get(key))
			if (!asset || asset.file.bytes.byteLength !== file.bytes.byteLength)
				continue
			const existing = new Uint8Array(asset.file.bytes)
			const incoming = new Uint8Array(file.bytes)
			let i = 0
			while (i < incoming.length && incoming[i] === existing[i]) i++
			if (i === incoming.length) return key
		}
	}

	private async snapshot(key: string): Promise<Snapshot> {
		if (key !== slot && !key.startsWith(prefix))
			throw new Error('Unknown photo')
		const tx = this.db.transaction(stores)
		const [header, steps, asset] = await Promise.all([
			result(tx.objectStore('sessions').get(key)),
			result(tx.objectStore('nodes').index('docId').getAll(key)),
			result(tx.objectStore('assets').get(key)),
		])
		return { header, steps, asset }
	}

	async reopen(key: string): Promise<EditSession> {
		const { header, steps, asset } = await this.snapshot(key)
		if (!header) throw new Error('Photo removed')
		const session = restoreSession(header, steps, asset)
		if (photoKey(session) !== key) throw new Error('Wrong photo')
		this.versions.set(key, header.revision)
		return session
	}

	// Check the row's revision again inside the deletion transaction. A stale
	// picker cannot delete edits made since it was opened in another tab.
	async remove(photo: RecentPhoto) {
		const { key, revision } = photo
		if (!key.startsWith(prefix)) throw new Error('Unknown photo')
		await this.mutate(key, (tx, pointer, prior) => {
			if (!prior || prior.revision !== revision)
				throw new SessionConflict()
			erase(tx, key)
			if (pointer?.key === key)
				tx.objectStore('sessions').put({
					docId: slot,
					revision: createDocId(),
					key: null,
				})
		})
		this.versions.delete(key)
		if (this.active === key) {
			this.active = null
			this.savedCount = 0
		}
	}

	// A reload can cancel an IndexedDB transaction before its first
	// request returns. Bridge only the outstanding changes in this tab.
	// The original file never goes into Web Storage.
	checkpoint() {
		const last = Array.from(this.pending.entries()).at(-1)
		if (!last) return
		const [revision, { key, session }] = last
		const revisions = [this.revision, ...this.pending.keys()]
		try {
			this.checkpointRevision = revision
			if (!session) {
				sessionStorage.setItem(
					pendingKey,
					JSON.stringify({ revisions, key, disabled: true })
				)
				return
			}
			const { history } = session
			const steps = Array.from(history.steps.values()).slice(
				this.active === key ? this.savedCount : 0
			)
			sessionStorage.setItem(
				pendingKey,
				JSON.stringify({
					revisions,
					header: {
						...sessionCursor(session, revision),
						preferred: [...history.preferred],
					},
					added: steps.map((step) => sessionRecord(history, step)),
				})
			)
		} catch {
			// The last committed snapshot is still valid if Web Storage is blocked.
		}
	}

	private resume({ header, steps, asset }: Snapshot, skip: boolean) {
		try {
			const raw = sessionStorage.getItem(pendingKey)
			sessionStorage.removeItem(pendingKey)
			if (!raw) return
			const pending = JSON.parse(raw)
			if (!pending.revisions.includes(this.revision ?? null)) return
			if (
				pending.disabled === true &&
				(!pending.key || pending.key === this.active)
			)
				return null
			if (
				skip ||
				!header ||
				pending.header.revision === this.revision ||
				pending.header.document.id !== header.document.id
			)
				return
			return restoreSession(
				{
					...header,
					...pending.header,
					preferred: new Map(pending.header.preferred),
				},
				steps.concat(
					pending.added.filter(
						({ step }: { step: EditStep }) =>
							step.index >= header.count
					)
				),
				asset
			)
		} catch {
			// A corrupt or inaccessible checkpoint cannot invalidate the database.
		}
	}

	// Upgrade the single-photo format as one atomic write. Until that
	// commits the original file, cursor and all its branches stay intact.
	async read(skip = false): Promise<EditSession | null> {
		const sessions = this.db.transaction('sessions').objectStore('sessions')
		const pointer: Pointer | Saved | undefined = await result(
			sessions.get(slot)
		)
		const legacy = pointer && 'document' in pointer
		this.revision = pointer?.revision
		this.disabled = !!pointer && 'disabled' in pointer
		this.active = legacy ? slot : (pointer?.key ?? null)
		// After removal, resume the existing sample instead of accumulating a
		// new Lenna entry every time the user clears their current photo.
		if (!skip && !this.disabled && !legacy && pointer?.key === null)
			this.active = (await this.find(null)) ?? null
		const snapshot =
			this.active && (!skip || legacy)
				? await this.snapshot(this.active)
				: { header: undefined, steps: [], asset: undefined }
		const { header, steps, asset } = snapshot
		if (header && this.active) {
			this.savedCount = header.count
			this.versions.set(this.active, header.revision)
			this.revision = header.revision
		}
		const resumed = this.resume(snapshot, skip)
		if (resumed === null && !this.disabled && this.active) {
			await this.disable(this.active)
			return null
		}
		if (!header || this.disabled) return null
		this.needsPreview = !header.preview
		const session = resumed ?? restoreSession(header, steps, asset)
		if (!legacy && photoKey(session) !== this.active)
			throw new Error('Wrong photo')
		if (legacy || resumed) await this.write(session)
		return skip ? null : session
	}

	// Issue both reads immediately. Their success events and all writes are
	// in the same IndexedDB transaction, including on pagehide in Safari.
	private mutate(
		key: string,
		operation: (
			tx: IDBTransaction,
			pointer: Pointer | undefined,
			prior: Saved | undefined
		) => void
	) {
		return new Promise<void>((resolve, reject) => {
			const tx = this.db.transaction(stores, 'readwrite')
			const sessions = tx.objectStore('sessions')
			const pointer = sessions.get(slot)
			const prior = sessions.get(key)
			let failure: unknown
			tx.onabort = () => reject(failure ?? tx.error)
			tx.oncomplete = () => resolve()
			prior.onsuccess = () => {
				try {
					operation(tx, pointer.result, prior.result)
					tx.commit?.()
				} catch (error) {
					failure = error
					tx.abort()
				}
			}
		})
	}

	write(session: EditSession, preview?: string) {
		return this.update(photoKey(session), session, preview)
	}

	disable(key: string) {
		return this.update(key, null)
	}

	private async update(
		key: string,
		session: EditSession | null,
		preview?: string
	) {
		if (key !== slot && !key.startsWith(prefix))
			throw new Error('Unknown photo')
		const revision = createDocId()
		this.pending.set(revision, { key, session })
		if (!session) this.checkpoint()
		try {
			await this.mutate(key, (tx, pointer, prior) => {
				if (
					!!pointer?.disabled !== this.disabled ||
					prior?.revision !== this.versions.get(key)
				)
					throw new SessionConflict()
				if (pointer && 'document' in pointer) {
					if (
						this.active !== slot ||
						pointer.revision !== this.revision ||
						(session &&
							(pointer as Saved).document?.id !==
								session.history.graph.document.id)
					)
						throw new SessionConflict()
					erase(tx, slot)
				}
				const sessions = tx.objectStore('sessions')
				if (!session) {
					erase(tx, key)
					sessions.put({ docId: slot, revision, disabled: true })
					return
				}
				const { history, file } = session
				if (!prior && file) {
					tx.objectStore('assets').put({
						assetId: key,
						sourceId: history.graph.document.sourceAssetId,
						file,
					})
				}
				const nodes = tx.objectStore('nodes')
				const count = prior?.count ?? 0
				const put = (step: EditStep) =>
					nodes.put({
						docId: key,
						...sessionRecord(history, step),
					})
				// Steps are immutable. Selecting a branch moves the cursor only.
				if (
					history.steps.size === count + 1 &&
					currentStep(history).index === count
				)
					put(currentStep(history))
				else if (history.steps.size > count)
					for (const step of history.steps.values())
						if (step.index >= count) put(step)
				sessions.put({
					docId: key,
					...sessionHeader(session, revision),
					preview: preview ?? prior?.preview,
					openedAt: Date.now(),
				})
				sessions.put({ docId: slot, key, revision })
			})
			this.revision = revision
			this.disabled = !session
			this.savedCount = session?.history.steps.size ?? 0
			this.active = session ? key : null
			if (session) this.versions.set(key, revision)
			else this.versions.delete(key)
			if (this.checkpointRevision === revision) {
				this.checkpointRevision = undefined
				try {
					sessionStorage.removeItem(pendingKey)
				} catch {
					// The committed revision supersedes this checkpoint.
				}
			}
		} finally {
			this.pending.delete(revision)
		}
	}
}
