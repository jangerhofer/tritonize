import {
	For,
	Show,
	createMemo,
	createSignal,
	onMount,
	type Component,
} from 'solid-js'
import {
	SessionConflict,
	type RecentPhoto,
} from '@/editor/storage/session_store'
import { Icon } from './design_icons'
import './recent_photos.css'

const Thumbnail: Component<{ photo: RecentPhoto }> = (props) => (
	<span class="recent-preview">
		<Show
			when={props.photo.preview}
			fallback={<Icon name="photo" size={24} />}
		>
			{(src) => <img src={src()} alt="" loading="lazy" />}
		</Show>
	</span>
)

function editCount(n: number) {
	return n === 1 ? '1 edit' : n + ' edits'
}

export const RecentPhotos: Component<{
	read: () => Promise<RecentPhoto[]>
	current: string | undefined
	onSelect: (photo: RecentPhoto) => void
	onRemove: (photo: RecentPhoto) => Promise<void>
	onClose: () => void
	onOpen: () => void
}> = (props) => {
	let dialog!: HTMLDialogElement
	let list!: HTMLUListElement
	let previous: HTMLButtonElement | undefined
	const [photos, setPhotos] = createSignal<RecentPhoto[]>()
	const [query, setQuery] = createSignal('')
	const visible = createMemo(() => {
		const term = query().trim().toLocaleLowerCase()
		return term
			? photos()?.filter((photo) =>
					photo.name.toLocaleLowerCase().includes(term)
				)
			: photos()
	})
	const [confirm, setConfirm] = createSignal<RecentPhoto>()
	const [error, setError] = createSignal('')
	const [removing, setRemoving] = createSignal(false)

	async function refresh() {
		try {
			setPhotos(await props.read())
		} catch {
			setError('Could not read saved photos in this browser.')
		}
	}
	onMount(() => {
		dialog.showModal()
		void refresh()
	})

	function close() {
		if (removing()) return
		dialog.close()
		props.onClose()
	}
	function cancel() {
		setConfirm(undefined)
		previous?.focus({ preventScroll: true })
	}
	async function remove(photo: RecentPhoto) {
		setRemoving(true)
		setError('')
		const index = visible()!.indexOf(photo)
		try {
			await props.onRemove(photo)
			setPhotos((items) => items!.filter((item) => item !== photo))
		} catch (reason) {
			setError(
				reason instanceof SessionConflict
					? 'This photo changed in another tab. Check the updated list before removing it.'
					: 'Could not remove this photo. Try again.'
			)
			await refresh()
		} finally {
			setRemoving(false)
			setConfirm(undefined)
			const rows =
				list.querySelectorAll<HTMLButtonElement>('.recent-select')
			const next =
				rows[index] ??
				rows[index - 1] ??
				dialog.querySelector<HTMLButtonElement>('.recent-open')
			next?.focus()
		}
	}

	return (
		<dialog
			class="recent-dialog"
			aria-labelledby="recent-title"
			ref={dialog}
			onCancel={(event) => {
				event.preventDefault()
				if (removing()) return
				if (confirm()) cancel()
				else close()
			}}
			onClick={(event) => {
				if (event.target !== dialog || removing()) return
				const r = dialog.getBoundingClientRect()
				if (
					event.clientX < r.left ||
					event.clientX > r.right ||
					event.clientY < r.top ||
					event.clientY > r.bottom
				) {
					if (confirm()) cancel()
					else close()
				}
			}}
		>
			<header>
				<h2 id="recent-title">
					{confirm() ? 'Remove saved photo?' : 'Recent photos'}
				</h2>
				<button
					class="icon"
					aria-label="Close recent photos"
					onClick={close}
					disabled={removing()}
				>
					<Icon name="close" size={18} />
				</button>
			</header>
			<div class="recent-library" hidden={!!confirm()}>
				<Show when={(photos()?.length ?? 0) > 5 || query()}>
					<input
						class="recent-search"
						type="search"
						aria-label="Search recent photos"
						placeholder="Search by filename"
						value={query()}
						onInput={(event) => setQuery(event.currentTarget.value)}
					/>
				</Show>
				<Show when={error()}>
					<p role="alert">{error()}</p>
				</Show>
				<Show when={!photos() && !error()}>
					<p role="status">Loading photos…</p>
				</Show>
				<Show when={visible()?.length === 0}>
					<p class="recent-empty" role="status">
						{query()
							? 'No matching photos.'
							: 'Open a photo to start a new history.'}
					</p>
				</Show>
				<ul ref={list} aria-label="Saved photos">
					<For each={visible()}>
						{(photo) => {
							const current = () => props.current === photo.key
							return (
								<li>
									<button
										class="recent-select"
										aria-current={
											current() ? 'true' : undefined
										}
										title={
											photo.name +
											' · ' +
											new Date(
												photo.openedAt
											).toLocaleString()
										}
										onClick={() => {
											close()
											if (!current())
												props.onSelect(photo)
										}}
									>
										<Thumbnail photo={photo} />
										<span class="recent-info">
											<strong dir="auto">
												{photo.name}
											</strong>
											<small>
												{photo.sample
													? 'Sample'
													: photo.width +
														' × ' +
														photo.height}{' '}
												· {editCount(photo.edits)}
											</small>
										</span>
										<Show when={current()}>
											<span class="recent-current">
												<Icon name="check" size={15} />
												<span>Current</span>
											</span>
										</Show>
									</button>
									<button
										class="icon recent-remove"
										aria-label={'Remove ' + photo.name}
										title="Remove saved photo"
										onClick={(event) => {
											previous = event.currentTarget
											setConfirm(photo)
											dialog
												.querySelector<HTMLButtonElement>(
													'.recent-cancel'
												)
												?.focus()
										}}
									>
										<svg
											width="17"
											height="17"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											stroke-width="1.7"
											stroke-linecap="round"
											stroke-linejoin="round"
											aria-hidden="true"
										>
											<path d="M3.5 6.5h17M9 6V3.5h6V6M5.5 7l1 12a2 2 0 0 0 2 1.8h7a2 2 0 0 0 2-1.8l1-12M10 10v7m4-7v7" />
										</svg>
									</button>
								</li>
							)
						}}
					</For>
				</ul>
				<footer>
					<p>
						Originals and edits stay in this browser. Clearing site
						data removes them.
					</p>
					<button
						class="recent-open"
						onClick={() => {
							close()
							props.onOpen()
						}}
					>
						<Icon name="open" />
						Open file
					</button>
				</footer>
			</div>
			<Show when={confirm()}>
				{(photo) => (
					<div class="recent-confirm">
						<div>
							<Thumbnail photo={photo()} />
							<strong dir="auto">{photo().name}</strong>
						</div>
						<p>
							This removes the saved copy and every edit branch
							from this browser. The file on disk stays unchanged.
							{photo().key === props.current
								? ' You can keep editing in this tab.'
								: ''}
						</p>
						<footer>
							<button
								class="recent-cancel"
								onClick={cancel}
								disabled={removing()}
							>
								Cancel
							</button>
							<button
								class="primary"
								onClick={() => void remove(photo())}
								disabled={removing()}
							>
								{removing() ? 'Removing…' : 'Remove photo'}
							</button>
						</footer>
					</div>
				)}
			</Show>
		</dialog>
	)
}
