import {
	Show,
	createSignal,
	onCleanup,
	onMount,
	type Component,
} from 'solid-js'
import { Portal } from 'solid-js/web'
import {
	createToneMask,
	brushPixels,
	feather,
	maxFeather,
	resizeGradient,
	type PhotoSize,
} from '@/editor/domain/tone_mask'
import type { ToneMask, MaskStroke } from '@/editor/types/domain'
import { Icon } from './design_icons'
import { MaskLayer, type MaskEdit } from './mask_layer'
import { Slider } from './slider'
import { PixelSlider } from './pixel_slider'
import './mask_editor.css'

const glyphs = {
	gradient:
		'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM4 6h16M4 9h16M6 12h2m3 0h2m3 0h2M7 16h.1m5 0h.1m5 0h.1',
	brush: 'M9.3 13.5 18 3.8a2.1 2.1 0 0 1 3.1 2.9L11 15.8M4 16a3.7 3.7 0 1 1 6.9 2.6C9 22 2 21 2 21s1.9-1.7 2-5Z',
	hand: 'M8 12V5a1.6 1.6 0 0 1 3.2 0v5-6a1.6 1.6 0 0 1 3.2 0v6-4.5a1.6 1.6 0 0 1 3.2 0v6-3a1.6 1.6 0 0 1 3.2 0v6a7.5 7.5 0 0 1-7.5 7.5h-.8c-3.5 0-5.1-2.6-6.8-5L3 13a1.7 1.7 0 0 1 2.6-2L8 13Z',
	trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
} as const

export const MaskIcon: Component<{ name: keyof typeof glyphs }> = (props) => (
	<svg
		width="16"
		height="16"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="1.65"
		stroke-linejoin="round"
		stroke-linecap="round"
		aria-hidden="true"
	>
		<path d={glyphs[props.name]} />
	</svg>
)

export const MaskToggle: Component<{
	enabled: boolean
	onToggle: () => void
}> = (props) => (
	<button
		class="icon mask-toggle"
		aria-label={props.enabled ? 'Disable mask' : 'Enable mask'}
		title={props.enabled ? 'Disable mask' : 'Enable mask'}
		onClick={props.onToggle}
	>
		<Icon name="eye" />
	</button>
)

const percent = (n: number) => n + '%'
const signed = (n: number) => (n > 0 ? '+' + n : String(n))

export const MaskEditor: Component<{
	mask: ToneMask
	art: HTMLDivElement
	photo: PhotoSize
	viewport: PhotoSize
	offset: { x: number; y: number }
	width: number
	height: number
	zoom: number
	visible: boolean
	onEdit: MaskEdit
	onCommit: () => void
	onCancel: () => void
	onToggle: () => void
	onDone: () => void
	onRemove: () => void
	onFilter: () => void
}> = (props) => {
	let panel!: HTMLDivElement
	onMount(() => {
		panel.scrollIntoView({ block: 'start' })
		panel.focus({ preventScroll: true })
	})
	const lastStroke = props.mask.strokes.at(-1)
	const [tool, setTool] = createSignal<'gradient' | 'brush'>(
		lastStroke ? 'brush' : 'gradient'
	)
	const [pan, setPan] = createSignal(false)
	const [overlay, setOverlay] = createSignal(false)
	const [mode, setMode] = createSignal<MaskStroke['mode']>(
		lastStroke?.mode ?? 'protect'
	)
	const maxSize = () =>
		Math.max(
			1,
			Math.floor(Math.min(props.photo.width, props.photo.height) * 0.6)
		)
	const [size, setSize] = createSignal(
		Math.min(
			maxSize(),
			lastStroke ? brushPixels(lastStroke.size, props.photo) : 10
		)
	)
	const [softness, setSoftness] = createSignal(lastStroke?.softness ?? 20)
	const panning = () => props.zoom > 1 && pan()
	const brushOnly = () => props.mask.gradient === false
	const useGradient = (enabled: boolean) => {
		if (!enabled) setMode('add')
		props.onEdit(
			{ ...props.mask, gradient: enabled },
			enabled ? 'Enabled gradient' : 'Brush only',
			enabled ? 'Gradient and strokes' : 'Painted areas only'
		)
	}
	onMount(() => {
		const resize = (event: KeyboardEvent) => {
			if (
				event.metaKey ||
				event.ctrlKey ||
				event.altKey ||
				!props.mask.enabled ||
				!props.visible ||
				panning() ||
				tool() !== 'brush' ||
				(event.target instanceof HTMLInputElement &&
					event.target.type !== 'range') ||
				document.querySelector('dialog[open]')
			)
				return
			const step =
				event.code === 'BracketLeft' || event.key === '['
					? -1
					: event.code === 'BracketRight' || event.key === ']'
						? 1
						: 0
			if (!step) return
			event.preventDefault()
			setSize((s) =>
				Math.min(
					maxSize(),
					Math.max(1, s + step * (event.shiftKey ? 10 : 1))
				)
			)
		}
		window.addEventListener('keydown', resize)
		onCleanup(() => window.removeEventListener('keydown', resize))
	})
	const choose = (next: 'gradient' | 'brush') => {
		setTool(next)
		setPan(false)
		props.onFilter()
	}
	const adjust = (key: 'exposure' | 'detail', label: string, value: number) =>
		props.onEdit(
			{ ...props.mask, [key]: value },
			label,
			key === 'exposure' ? signed(value) : percent(value),
			'mask-' + key
		)
	const gradient = () => {
		const { start, end } = createToneMask(0.5, props.photo.height)
		props.onEdit(
			{ ...props.mask, start, end, gradient: true },
			'Reset gradient',
			'Top to bottom'
		)
	}
	return (
		<div
			class="mask-panel"
			ref={panel}
			role="group"
			aria-label="Mask"
			tabindex="-1"
		>
			<Portal mount={props.art}>
				<MaskLayer
					mask={props.mask}
					photo={props.photo}
					viewport={props.viewport}
					offset={props.offset}
					width={props.width}
					height={props.height}
					zoom={props.zoom}
					visible={props.visible && props.mask.enabled}
					tool={panning() ? 'pan' : tool()}
					overlay={overlay()}
					mode={mode()}
					size={size()}
					softness={softness()}
					onEdit={props.onEdit}
					onCommit={props.onCommit}
					onCancel={props.onCancel}
				/>
			</Portal>
			<div class="section-title">
				<h2>
					Mask{' '}
					<MaskToggle
						enabled={props.mask.enabled}
						onToggle={props.onToggle}
					/>
				</h2>
				<button
					class="mask-done"
					title="Finish editing the mask (Esc)"
					onClick={props.onDone}
				>
					<Icon name="check" size={15} />
					Done
				</button>
			</div>
			<Show
				when={props.mask.enabled}
				fallback={
					<div class="mask-paused">
						<p>
							Mask disabled. Your gradient and strokes are saved
							with this edit.
						</p>
						<button class="reset" onClick={props.onToggle}>
							Turn mask back on
						</button>
					</div>
				}
			>
				<div class="mask-tools" role="group" aria-label="Mask tools">
					<button
						aria-pressed={!panning() && tool() === 'gradient'}
						onClick={() => choose('gradient')}
					>
						<MaskIcon name="gradient" />
						Gradient
					</button>
					<button
						aria-pressed={!panning() && tool() === 'brush'}
						onClick={() => choose('brush')}
					>
						<MaskIcon name="brush" />
						Brush
					</button>
					<Show when={props.zoom > 1}>
						<button
							class="mask-pan"
							aria-label="Pan image"
							title="Pan image"
							aria-pressed={panning()}
							onClick={() => setPan((v) => !v)}
						>
							<MaskIcon name="hand" />
						</button>
					</Show>
				</div>
				<div class="mask-overlay-row">
					<label class="check">
						<input
							type="checkbox"
							checked={overlay()}
							onChange={(e) => {
								setOverlay(e.currentTarget.checked)
								props.onFilter()
							}}
						/>
						Show mask
					</label>
					<Show
						when={tool() === 'gradient'}
						fallback={
							<button
								class="mask-plain"
								disabled={!props.mask.strokes.length}
								onClick={() =>
									props.onEdit(
										{ ...props.mask, strokes: [] },
										'Cleared brush',
										brushOnly()
											? 'Empty mask'
											: 'Gradient only'
									)
								}
							>
								Clear strokes
							</button>
						}
					>
						<button
							class="mask-plain"
							aria-label="Flip gradient"
							disabled={brushOnly()}
							onClick={() =>
								props.onEdit(
									{
										...props.mask,
										start: props.mask.end,
										end: props.mask.start,
									},
									'Flipped gradient',
									'Reversed direction'
								)
							}
						>
							<Icon name="reverse" size={15} />
							Flip
						</button>
						<button
							class="icon"
							title="Reset gradient"
							aria-label="Reset gradient"
							onClick={gradient}
						>
							<Icon name="reset" size={15} />
						</button>
					</Show>
				</div>
				<Show
					when={props.visible}
					fallback={
						<button
							class="mask-filter reset"
							onClick={props.onFilter}
						>
							Return to Filtered to edit
						</button>
					}
				>
					<p class="mask-instruction" id="mask-instruction">
						{panning()
							? 'Drag to pan. Hold Shift to move horizontally or vertically.'
							: tool() === 'gradient'
								? brushOnly()
									? 'Drag on the photo to add a gradient.'
									: 'Hold Shift to draw horizontally or vertically. Arrow keys nudge a handle by 1 px.'
								: 'Hold Shift for horizontal or vertical strokes. Use [ and ] to resize.'}
					</p>
				</Show>
				<Show
					when={tool() === 'gradient'}
					fallback={
						<div class="mask-brush">
							<div
								class="mask-modes"
								role="group"
								aria-label="Brush mode"
							>
								<button
									aria-pressed={mode() === 'protect'}
									onClick={() => {
										choose('brush')
										setMode('protect')
									}}
								>
									<Icon name="remove" size={16} />
									Protect
								</button>
								<button
									aria-pressed={mode() === 'add'}
									onClick={() => {
										choose('brush')
										setMode('add')
									}}
								>
									<Icon name="add" size={16} />
									Add
								</button>
							</div>
							<div class="mask-sliders">
								<PixelSlider
									label="Brush size"
									max={maxSize()}
									value={size()}
									onInput={setSize}
								/>
								<Slider
									label="Softness"
									min={0}
									max={100}
									step={1}
									value={softness()}
									format={percent}
									onInput={setSoftness}
								/>
							</div>
							<label class="check brush-only">
								<input
									type="checkbox"
									checked={brushOnly()}
									onChange={(e) =>
										useGradient(!e.currentTarget.checked)
									}
								/>
								Brush only
							</label>
						</div>
					}
				>
					<Show
						when={!brushOnly()}
						fallback={
							<button
								class="reset"
								onClick={() => useGradient(true)}
							>
								Enable gradient
							</button>
						}
					>
						<PixelSlider
							label="Feather"
							max={maxFeather(props.mask, props.photo)}
							value={Math.max(
								1,
								Math.round(feather(props.mask, props.photo))
							)}
							onCommit={props.onCommit}
							onInput={(v) =>
								props.onEdit(
									resizeGradient(props.mask, v, props.photo),
									'Mask feather',
									v + ' px',
									'mask-feather'
								)
							}
						/>
					</Show>
				</Show>
				<div class="mask-adjust">
					<h3>Local adjustments</h3>
					<div class="mask-sliders">
						<Slider
							label="Exposure"
							min={-100}
							max={100}
							step={1}
							value={props.mask.exposure}
							format={signed}
							onInput={(v) =>
								adjust('exposure', 'Mask exposure', v)
							}
						/>
						<Slider
							label="Detail"
							min={0}
							max={100}
							step={1}
							value={props.mask.detail}
							format={percent}
							onInput={(v) => adjust('detail', 'Mask detail', v)}
						/>
					</div>
				</div>
			</Show>
			<button class="mask-remove reset" onClick={props.onRemove}>
				<MaskIcon name="trash" />
				Remove mask
			</button>
		</div>
	)
}
