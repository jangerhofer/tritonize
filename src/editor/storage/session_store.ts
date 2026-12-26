import { currentStep, type EditStep } from '@/editor/domain/edit_history'
import { createDocId } from '@/editor/domain/ids'
import { openEditorDB } from './db'
import {
	restoreSession,
	sessionCursor,
	sessionHeader,
	type EditSession,
	type PhotoFile,
} from './edit_session'

// Reserve one slot in the existing stores. Replacing or forgetting this
// photo must never clear documents saved by the general-purpose repository.
const slot = 'tritonize.current'
const pendingKey = 'tritonize.pending.v1'
const stores = ['sessions', 'nodes', 'assets']
type Header = ReturnType<typeof sessionHeader>
type Saved = Header | { revision: string; disabled: true }
type Snapshot = {
	header: Saved | undefined
	steps: unknown[]
	asset: { sourceId: string; file: PhotoFile } | undefined
}

export class SessionConflict extends Error {}

export class SessionStore {
	private revision: string | undefined
	private savedCount = 0
	private disabled = false
	private pending = new Map<string, EditSession | null>()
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

	// A reload can cancel an IndexedDB transaction before its first
	// request returns. Bridge only the outstanding changes in this tab.
	// The original file never goes into Web Storage.
	checkpoint() {
		const last = Array.from(this.pending.entries()).at(-1)
		if (!last) return
		const [revision, session] = last
		const revisions = [this.revision, ...this.pending.keys()]
		try {
			this.checkpointRevision = revision
			if (!session) {
				sessionStorage.setItem(
					pendingKey,
					JSON.stringify({ revisions, disabled: true })
				)
				return
			}
			const { history } = session
			const steps = Array.from(history.steps.values()).slice(
				this.savedCount
			)
			sessionStorage.setItem(
				pendingKey,
				JSON.stringify({
					revisions,
					header: {
						...sessionCursor(session, revision),
						preferred: [...history.preferred],
					},
					added: steps.map((step) => ({
						step,
						node: history.graph.nodes.get(step.id),
					})),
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
			if (pending.disabled === true) return null
			if (
				skip ||
				!header ||
				'disabled' in header ||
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

	// Read all three stores in one transaction, so the image cannot come
	// from a newer tab's session than the timeline.
	async read(skip = false): Promise<EditSession | null> {
		const snapshot = await new Promise<Snapshot>((resolve, reject) => {
			const tx = this.db.transaction(stores, 'readonly')
			const header = tx.objectStore('sessions').get(slot)
			const steps = skip
				? null
				: tx.objectStore('nodes').index('docId').getAll(slot)
			const asset = skip ? null : tx.objectStore('assets').get(slot)
			tx.onabort = () => reject(tx.error)
			tx.oncomplete = () =>
				resolve({
					header: header.result,
					steps: steps?.result ?? [],
					asset: asset?.result,
				})
		})
		const { header, steps, asset } = snapshot
		this.revision = header?.revision
		this.disabled = !!header && 'disabled' in header
		this.savedCount = header && 'count' in header ? header.count : 0
		const resumed = this.resume(snapshot, skip)
		if (resumed !== undefined && !this.disabled) {
			await this.write(resumed)
			return resumed
		}
		if (skip || !header || this.disabled) return null
		return restoreSession(header, steps, asset)
	}

	// Start the transaction immediately, including when pagehide finishes
	// a live gesture. IndexedDB serializes writes to these stores.
	write(session: EditSession | null): Promise<void> {
		return new Promise((resolve, reject) => {
			const tx = this.db.transaction(stores, 'readwrite')
			const sessions = tx.objectStore('sessions')
			const nodes = tx.objectStore('nodes')
			const assets = tx.objectStore('assets')
			const request = sessions.get(slot)
			const revision = createDocId()
			this.pending.set(revision, session)
			if (!session) this.checkpoint()
			let failure: unknown
			tx.onabort = () => {
				this.pending.delete(revision)
				reject(failure ?? tx.error)
			}
			tx.oncomplete = () => {
				this.pending.delete(revision)
				this.revision = revision
				this.disabled = !session
				this.savedCount = session?.history.steps.size ?? 0
				if (this.checkpointRevision === revision) {
					this.checkpointRevision = undefined
					try {
						sessionStorage.removeItem(pendingKey)
					} catch {
						// The committed revision supersedes this checkpoint.
					}
				}
				resolve()
			}
			request.onsuccess = () => {
				try {
					const prior: Saved | undefined = request.result
					if (prior?.revision !== this.revision)
						throw new SessionConflict()
					const samePhoto =
						session &&
						prior &&
						'document' in prior &&
						prior.document?.id === session.history.graph.document.id
					if (!samePhoto) {
						// Node keys are [slot, string]. The empty array sorts
						// above every string in the second component.
						nodes.delete(IDBKeyRange.bound([slot], [slot, []]))
						assets.delete(slot)
					}
					if (!session) {
						// Remember the opt-out atomically with deletion, so another
						// tab's palette settings cannot inadvertently re-enable it.
						sessions.put({ docId: slot, revision, disabled: true })
					} else {
						const { history, file } = session
						if (!samePhoto && file) {
							assets.put({
								assetId: slot,
								sourceId: history.graph.document.sourceAssetId,
								file,
							})
						}
						const count = samePhoto ? prior.count : 0
						const put = (step: EditStep) =>
							nodes.put({
								docId: slot,
								step,
								node: history.graph.nodes.get(step.id),
							})
						// Steps are immutable. Undo, redo and branch selection
						// only move the cursor and never rewrite image data.
						if (
							history.steps.size === count + 1 &&
							currentStep(history).index === count
						)
							put(currentStep(history))
						else if (history.steps.size > count)
							for (const step of history.steps.values())
								if (step.index >= count) put(step)
						sessions.put({
							docId: slot,
							...sessionHeader(session, revision),
						})
					}
					tx.commit?.()
				} catch (error) {
					failure = error
					tx.abort()
				}
			}
		})
	}
}
