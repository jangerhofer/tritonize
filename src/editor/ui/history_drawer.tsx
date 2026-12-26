import {
	For,
	Show,
	createEffect,
	createMemo,
	onCleanup,
	onMount,
	type Component,
} from 'solid-js'
import { getNodePath } from '@/editor/domain'
import {
	historyRows,
	type EditHistory,
	type HistoryRow,
} from '@/editor/domain/edit_history'
import type { NodeId } from '@/editor/types/domain'
import { Icon } from './design_icons'
import { drawVariant, mapTones, type ToneSample } from './tone_preview'
import './history_drawer.css'

const number = (n: number) => String(n).padStart(2, '0')

const saveMessages = {
	saving: 'Saving…',
	saved: 'Photo and history saved',
	off: 'This tab only',
	failed: 'Storage update failed',
	unavailable: 'Storage unavailable',
	conflict: 'Newer session in another tab',
} as const
export type SaveStatus = keyof typeof saveMessages

// History thumbnails share a smaller copy of the variant luminance sample.
// No worker jobs or image encodes are needed when opening the drawer.
function thumbnailSample(sample: ToneSample): ToneSample {
	const { width, height, luminance } = sample
	const stride = Math.max(1, Math.ceil(Math.max(width, height) / 96))
	if (stride === 1) return sample
	const w = Math.ceil(width / stride)
	const h = Math.ceil(height / stride)
	const pixels = new Uint8Array(w * h)
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++)
			pixels[y * w + x] = luminance[(y * width + x) * stride]!
	}
	return { ...sample, width: w, height: h, luminance: pixels }
}

const Connector: Component<{ row: HistoryRow; indent: number }> = (props) => {
	const x = (level: number) => 8 + level * props.indent
	const dot = () => x(props.row.level)
	const path = () => {
		const { level, fork, guides, step, hasChildren } = props.row
		const lines = guides.map((l) => 'M' + x(l) + ' 0v60')
		if (fork) {
			const start = x(level - 1)
			lines.push('M' + start + ' 0V20Q' + start + ' 30 ' + dot() + ' 30')
		} else if (step.parentId) lines.push('M' + dot() + ' 0v30')
		if (hasChildren) lines.push('M' + dot() + ' 30v30')
		return lines.join(' ')
	}
	return (
		<svg
			class="history-lines"
			width={dot() + 9}
			height="60"
			aria-hidden="true"
		>
			<path d={path()} stroke="#53535c" stroke-width="1.5" fill="none" />
			<circle cx={dot()} cy="30" r="3.5" />
		</svg>
	)
}

export const HistoryDrawer: Component<{
	history: EditHistory
	sample: ToneSample
	remember: boolean
	saveStatus: SaveStatus
	onRememberChange: (enabled: boolean) => void
	onSelect: (id: NodeId) => void
	onClose: () => void
}> = (props) => {
	const sample = createMemo(() => thumbnailSample(props.sample))
	const steps = createMemo(() => props.history.steps)
	const layout = createMemo(() => historyRows(steps()))
	const rows = () => layout().rows
	const count = () => steps().size - 1
	const latest = createMemo(() => Array.from(steps().values()).at(-1)!)
	const head = () => props.history.graph.document.headNodeId
	const active = createMemo(
		() => new Set(getNodePath(props.history.graph).map((node) => node.id))
	)
	const indent = createMemo(
		() => 48 / rows().reduce((max, row) => Math.max(max, row.level), 3)
	)
	let list!: HTMLOListElement
	function revealCurrent() {
		list.querySelector('[aria-current="step"]')?.scrollIntoView({
			block: 'nearest',
		})
	}
	onMount(() => {
		const observer = new ResizeObserver(revealCurrent)
		observer.observe(list)
		onCleanup(() => observer.disconnect())
	})
	createEffect(() => {
		head()
		const frame = requestAnimationFrame(revealCurrent)
		onCleanup(() => cancelAnimationFrame(frame))
	})
	function move(event: KeyboardEvent, index: number) {
		const target =
			event.key === 'ArrowDown'
				? index + 1
				: event.key === 'ArrowUp'
					? index - 1
					: event.key === 'Home'
						? 0
						: event.key === 'End'
							? rows().length - 1
							: null
		if (target === null) return
		event.preventDefault()
		const row = rows()[target]
		if (!row) return
		list.children[target]
			?.querySelector('button')
			?.focus({ preventScroll: true })
		props.onSelect(row.step.id)
	}
	return (
		<aside
			class="history-drawer"
			aria-label="Edit history"
			id="edit-history"
		>
			<div class="history-top">
				<div>
					<h2>History</h2>
					<span aria-live="polite">
						{count()} {count() === 1 ? 'edit' : 'edits'}
						<Show when={layout().branches > 1}>
							{' '}
							· {layout().branches} branches
						</Show>
					</span>
				</div>
				<button
					class="history-latest"
					aria-label="Go to latest edit"
					disabled={head() === latest().id}
					onClick={() => props.onSelect(latest().id)}
				>
					Latest
				</button>
				<button
					class="icon"
					aria-label="Close history"
					title="Close history (Esc)"
					onClick={props.onClose}
				>
					<Icon name="close" size={16} />
				</button>
			</div>
			<ol class="history-list" ref={list} aria-label="Edit steps">
				<For each={rows().map((row) => row.step)}>
					{(step, i) => {
						const row = () => rows()[i()]!
						const selected = () => head() === step.id
						const parent = () =>
							step.parentId
								? steps().get(step.parentId)?.index
								: undefined
						let canvas!: HTMLCanvasElement
						createEffect(() => {
							const { colors, sigmoidMidpoint, sigmoidStrength } =
								step.edit
							drawVariant(
								canvas,
								mapTones(
									sample(),
									sigmoidMidpoint,
									sigmoidStrength,
									colors.length,
									step.edit.mask
								),
								colors
							)
						})
						return (
							<li
								classList={{ 'on-path': active().has(step.id) }}
							>
								<button
									class="history-step"
									data-step={step.index}
									data-parent={parent()}
									aria-current={
										selected() ? 'step' : undefined
									}
									aria-label={
										'Step ' +
										step.index +
										', ' +
										step.label +
										', ' +
										step.detail +
										(row().fork
											? ', branched from step ' + parent()
											: '')
									}
									title={
										step.label +
										' · ' +
										step.detail +
										(step.parentId
											? ' · From step ' + parent()
											: '')
									}
									onClick={() => props.onSelect(step.id)}
									onKeyDown={(event) => move(event, i())}
								>
									<Connector row={row()} indent={indent()} />
									<canvas
										class="history-thumb"
										ref={canvas}
										aria-hidden="true"
									/>
									<span class="history-description">
										<strong>{step.label}</strong>
										<small>
											<Show when={row().fork}>
												<span class="history-origin">
													<Icon
														name="branch"
														size={12}
													/>{' '}
													{number(parent()!)}
												</span>
											</Show>
											<span>{step.detail}</span>
										</small>
									</span>
									<span class="history-number">
										{number(step.index)}
									</span>
								</button>
							</li>
						)
					}}
				</For>
			</ol>
			<Show when={layout().branches === 1}>
				<p class="history-tip">
					<Icon name="branch" size={16} />
					{count()
						? 'Edit from an earlier step to start a branch.'
						: 'Your edits will appear here.'}
				</p>
			</Show>
			<label
				class="history-save"
				title="Turning this off removes the open photo and its history from this browser and pauses saving. Other saved photos stay available."
			>
				<span>
					Save in this browser
					<small id="history-save-status" role="status">
						{saveMessages[props.saveStatus]}
					</small>
				</span>
				<input
					type="checkbox"
					role="switch"
					aria-label="Save photo and history in this browser"
					aria-describedby="history-save-status"
					checked={
						props.remember &&
						props.saveStatus !== 'unavailable' &&
						props.saveStatus !== 'conflict'
					}
					disabled={
						props.saveStatus === 'unavailable' ||
						props.saveStatus === 'conflict'
					}
					onChange={(event) =>
						props.onRememberChange(event.currentTarget.checked)
					}
				/>
			</label>
		</aside>
	)
}
