import {
	For,
	Show,
	createEffect,
	createMemo,
	createSignal,
	onCleanup,
	onMount,
	type Component,
} from 'solid-js'
import {
	brushPercent,
	centerOf,
	feather,
	moveGradient,
	pixelCenter,
	orthogonal,
	type PhotoSize,
} from '@/editor/domain/tone_mask'
import type { MaskPoint, MaskStroke, ToneMask } from '@/editor/types/domain'
import { MaskRaster, type RasterArea } from '@/editor/engine/mask_raster'

export type MaskEdit = (
	next: ToneMask,
	label: string,
	detail: string,
	key?: string
) => void
type Handle = 'start' | 'end' | 'center'
const titles = {
	start: 'Full effect',
	end: 'No effect',
	center: 'Move gradient',
}
const unit = (n: number) => Math.max(0, Math.min(1, n))
const position = ([x, y]: MaskPoint) => ({
	left: x * 100 + '%',
	top: y * 100 + '%',
})

const Coverage: Component<{
	mask: ToneMask
	photo: PhotoSize
	viewport: PhotoSize
	width: number
	height: number
	offset: { x: number; y: number }
}> = (props) => {
	let canvas!: HTMLCanvasElement
	let buffers:
		| {
				ctx: CanvasRenderingContext2D
				image: ImageData
				raster: MaskRaster
		  }
		| undefined
	function allocate(width: number, height: number, area: RasterArea) {
		canvas.width = width
		canvas.height = height
		const ctx = canvas.getContext('2d')!
		const image = ctx.createImageData(width, height)
		for (let i = 0; i < image.data.length; i += 4) {
			image.data[i] = 255
			image.data[i + 1] = 70
			image.data[i + 2] = 42
		}
		return { ctx, image, raster: new MaskRaster(width, height, area) }
	}
	// Crop the overlay to the viewport on large photos. At close zoom each
	// painted pixel gets its own sample without a photo-sized RGBA buffer.
	const region = createMemo(() => {
		const { width, height } = props.photo
		const ratio = Math.min(
			1,
			Math.max(
				2048 / Math.max(width, height),
				(props.width / width) * window.devicePixelRatio
			)
		)
		const fullWidth = Math.max(1, Math.round(width * ratio))
		const fullHeight = Math.max(1, Math.round(height * ratio))
		const { x, y } = props.offset
		const halfW = props.viewport.width / 2 + 64
		const halfH = props.viewport.height / 2 + 64
		const u = (p: number) => unit(0.5 + (p - x) / props.width) * fullWidth
		const v = (p: number) => unit(0.5 + (p - y) / props.height) * fullHeight
		const left = Math.floor(u(-halfW)),
			top = Math.floor(v(-halfH))
		const w = Math.max(1, Math.ceil(u(halfW)) - left)
		const h = Math.max(1, Math.ceil(v(halfH)) - top)
		return {
			area: { left, top, fullWidth, fullHeight },
			width: w,
			height: h,
		}
	})
	createEffect(() => {
		const mask = props.mask
		const { area, width, height } = region()
		const frame = requestAnimationFrame(() => {
			if (buffers?.raster.area !== area) {
				buffers = allocate(width, height, area)
				canvas.style.left = (100 * area.left) / area.fullWidth + '%'
				canvas.style.top = (100 * area.top) / area.fullHeight + '%'
				canvas.style.width = (100 * width) / area.fullWidth + '%'
				canvas.style.height = (100 * height) / area.fullHeight + '%'
			}
			const { ctx, image, raster } = buffers
			const weights = raster.update(mask).data
			for (let i = 0; i < weights.length; i++)
				image.data[4 * i + 3] = weights[i]!
			ctx.putImageData(image, 0, 0)
		})
		onCleanup(() => cancelAnimationFrame(frame))
	})
	return <canvas class="mask-overlay" ref={canvas} aria-hidden="true" />
}

export const MaskLayer: Component<{
	mask: ToneMask
	photo: PhotoSize
	viewport: PhotoSize
	offset: { x: number; y: number }
	width: number
	height: number
	zoom: number
	visible: boolean
	overlay: boolean
	tool: 'gradient' | 'brush' | 'pan'
	mode: MaskStroke['mode']
	size: number
	softness: number
	onEdit: MaskEdit
	onCommit: () => void
	onCancel: () => void
}> = (props) => {
	let layer!: HTMLDivElement
	let drag:
		| {
				id: number
				kind: Handle | 'new' | 'brush'
				origin: MaskPoint
				tip: MaskPoint
				shift: boolean
				base: ToneMask
				bounds: DOMRect
				points: MaskPoint[]
		  }
		| undefined
	const [cursor, setCursor] = createSignal<MaskPoint>()
	const diameter = () =>
		(props.size * props.width * props.zoom) / props.photo.width
	const point = (event: PointerEvent, rect: DOMRect): MaskPoint => {
		const hit: MaskPoint = [
			unit((event.clientX - rect.x) / rect.width),
			unit((event.clientY - rect.y) / rect.height),
		]
		return props.tool === 'brush' && props.size === 1
			? pixelCenter(hit, props.photo)
			: hit
	}

	function adjust(next: ToneMask, key = '') {
		const pixels = feather(next, props.photo)
		if (pixels < 1 - 1e-6) return
		props.onEdit(
			next.gradient === false ? { ...next, gradient: true } : next,
			'Moved gradient',
			Math.round(pixels) + ' px feather',
			key
		)
	}

	function pointerDown(event: PointerEvent) {
		if (
			event.button !== 0 ||
			drag ||
			!props.visible ||
			props.tool === 'pan'
		)
			return
		event.stopPropagation()
		const button = (event.target as Element).closest<HTMLElement>(
			'[data-handle]'
		)
		button?.focus({ preventScroll: true })
		const handle = button?.dataset['handle'] as Handle | undefined
		const bounds = layer.getBoundingClientRect()
		layer.setPointerCapture(event.pointerId)
		const origin = point(event, bounds)
		drag = {
			id: event.pointerId,
			base: props.mask,
			origin,
			tip: origin,
			shift: event.shiftKey,
			bounds,
			points: [],
			kind: props.tool === 'brush' ? 'brush' : (handle ?? 'new'),
		}
		if (drag.kind === 'brush') pointerMove(event)
	}

	function pointerMove(event: PointerEvent) {
		if (!drag) {
			if (props.tool === 'brush')
				setCursor(point(event, layer.getBoundingClientRect()))
			return
		}
		if (drag.id !== event.pointerId) return
		const { bounds, kind, points } = drag
		const p = point(event, bounds)
		drag.tip = p
		if (kind === 'brush') {
			// Preserve tight turns between display frames for a stylus or
			// fast pointer. Send the resulting segments in a single edit.
			const before = points.length
			const append = (sample: MaskPoint) => {
				const last = points.at(-1)
				if (
					last &&
					Math.hypot(
						(sample[0] - last[0]) * props.photo.width,
						(sample[1] - last[1]) * props.photo.height
					) < Math.min(0.75, props.size / 5)
				)
					return
				points.push(sample)
			}
			for (const sample of event.getCoalescedEvents?.() ?? [])
				append(point(sample, bounds))
			append(p)
			if (before === points.length && drag.shift === event.shiftKey)
				return
		}
		previewDrag(event.shiftKey)
	}

	// Always derive the constrained preview from the untouched drag. Pressing
	// and releasing Shift mid-stroke must neither add paint nor split history.
	function previewDrag(shift: boolean) {
		if (!drag) return
		drag.shift = shift
		const { base, origin, kind, points, tip } = drag
		const p = shift ? orthogonal(origin, tip, props.photo) : tip
		if (kind === 'brush') {
			setCursor(p)
			const stroke: MaskStroke = {
				mode: props.mode,
				size: brushPercent(props.size, props.photo),
				softness: props.softness,
				points:
					shift && points.length > 1 ? [origin, p] : points.slice(),
			}
			props.onEdit(
				{ ...base, strokes: [...base.strokes, stroke] },
				props.mode === 'protect' ? 'Protected area' : 'Brushed in mask',
				'Brush · ' + props.size + ' px',
				'mask-drag'
			)
			return
		}
		if (kind === 'new')
			adjust({ ...base, start: origin, end: p }, 'mask-drag')
		else if (kind === 'center')
			adjust(
				moveGradient(base, p[0] - origin[0], p[1] - origin[1]),
				'mask-drag'
			)
		else {
			// The visible handle may sit off the gradient axis on short fades.
			// Snap the true endpoint relative to the fixed end of the gradient.
			const next: MaskPoint = [
				unit(base[kind][0] + (tip[0] - origin[0])),
				unit(base[kind][1] + (tip[1] - origin[1])),
			]
			const fixed = kind === 'start' ? base.end : base.start
			adjust(
				{
					...base,
					[kind]: shift ? orthogonal(fixed, next, props.photo) : next,
				},
				'mask-drag'
			)
		}
	}

	function finish(cancel = false) {
		if (!drag) return
		const id = drag.id
		if (drag.kind === 'brush') setCursor(drag.tip)
		drag = undefined
		if (layer.hasPointerCapture(id)) layer.releasePointerCapture(id)
		if (cancel) props.onCancel()
		else props.onCommit()
		if (cancel) setCursor(undefined)
	}

	function moveHandle(event: KeyboardEvent, handle: Handle) {
		const step = event.shiftKey ? 10 : 1
		const dx =
			(event.key === 'ArrowLeft'
				? -step
				: event.key === 'ArrowRight'
					? step
					: 0) / props.photo.width
		const dy =
			(event.key === 'ArrowUp'
				? -step
				: event.key === 'ArrowDown'
					? step
					: 0) / props.photo.height
		if (!dx && !dy) return
		event.stopPropagation()
		event.preventDefault()
		const mask = props.mask
		if (handle === 'center') adjust(moveGradient(mask, dx, dy))
		else
			adjust({
				...mask,
				[handle]: [
					unit(mask[handle][0] + dx),
					unit(mask[handle][1] + dy),
				],
			})
	}

	onMount(() => {
		const key = (e: KeyboardEvent) => {
			if (!drag) return
			if (e.key === 'Shift') {
				if (!e.repeat) previewDrag(true)
				return
			}
			if (
				e.key === 'Escape' ||
				((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z')
			) {
				e.preventDefault()
				e.stopPropagation()
				finish(true)
			} else if (!['Shift', 'Control', 'Meta', 'Alt'].includes(e.key))
				finish()
		}
		const commit = () => finish()
		const release = (e: KeyboardEvent) => {
			if (e.key === 'Shift' && drag?.shift) previewDrag(false)
		}
		window.addEventListener('keydown', key, true)
		window.addEventListener('keyup', release, true)
		window.addEventListener('blur', commit)
		onCleanup(() => {
			window.removeEventListener('keydown', key, true)
			window.removeEventListener('keyup', release, true)
			window.removeEventListener('blur', commit)
		})
	})

	const guides = createMemo(() => {
		const {
			width: w,
			height: h,
			mask: { start, end },
		} = props
		const dx = (end[0] - start[0]) * w,
			dy = (end[1] - start[1]) * h
		const length = Math.hypot(dx, dy)
		const scale = Math.hypot(w, h) / length
		const x = -dy * scale,
			y = dx * scale
		const line = (p: MaskPoint) =>
			'M' +
			(p[0] * w - x) +
			' ' +
			(p[1] * h - y) +
			'l' +
			2 * x +
			' ' +
			2 * y
		const path =
			line(start) +
			line(end) +
			'M' +
			start[0] * w +
			' ' +
			start[1] * h +
			'l' +
			dx +
			' ' +
			dy
		// Keep tight feathers usable on a phone. Slide the two end handles
		// along their own guides without moving either threshold on the photo.
		const center = centerOf(props.mask)
		const gap = 40 / props.zoom
		if (length >= 2 * gap) return { path, start, center, end }
		const offset = Math.sqrt(gap ** 2 - (length / 2) ** 2) / length
		function place(
			p: MaskPoint,
			side: number,
			avoid?: MaskPoint
		): MaskPoint {
			for (const n of [side, -side, 2 * side, -2 * side]) {
				const u = p[0] - (n * dy * offset) / w
				const v = p[1] + (n * dx * offset) / h
				if (u < 0 || u > 1 || v < 0 || v > 1) continue
				if (
					avoid &&
					Math.hypot((u - avoid[0]) * w, (v - avoid[1]) * h) <
						gap - 0.01
				)
					continue
				return [u, v]
			}
			return p
		}
		const full = place(start, 1)
		return { path, start: full, center, end: place(end, -1, full) }
	})
	return (
		<div
			ref={layer}
			class="mask-layer"
			data-tool={props.tool}
			hidden={!props.visible}
			style={{ '--mask-scale': 1 / props.zoom }}
			onPointerDown={pointerDown}
			onPointerMove={pointerMove}
			onPointerUp={(e) => {
				if (drag?.id === e.pointerId) {
					pointerMove(e)
					finish()
					if (e.pointerType !== 'mouse') setCursor(undefined)
				}
			}}
			onPointerCancel={(e) => {
				if (drag?.id === e.pointerId) finish(true)
			}}
			onLostPointerCapture={(e) => {
				if (drag?.id === e.pointerId) finish()
			}}
			onPointerLeave={() => {
				if (!drag) setCursor(undefined)
			}}
			onDblClick={(e) => e.stopPropagation()}
		>
			<Show when={props.overlay && props.visible}>
				<Coverage
					mask={props.mask}
					photo={props.photo}
					viewport={props.viewport}
					offset={props.offset}
					width={props.width * props.zoom}
					height={props.height * props.zoom}
				/>
			</Show>
			<Show
				when={
					props.tool === 'gradient' && props.mask.gradient !== false
				}
			>
				<svg
					class="mask-guides"
					aria-hidden="true"
					width="100%"
					height="100%"
					fill="none"
				>
					<path
						d={guides().path}
						stroke="#121215"
						stroke-opacity=".65"
						stroke-width={2.5 / props.zoom}
					/>
					<path
						d={guides().path}
						stroke="white"
						stroke-opacity=".95"
						stroke-width={1.25 / props.zoom}
					/>
				</svg>
				<For each={['start', 'end', 'center'] as const}>
					{(handle) => (
						<button
							class="mask-handle"
							data-handle={handle}
							style={position(guides()[handle])}
							title={titles[handle] + ' · Drag or use arrow keys'}
							aria-label={titles[handle]}
							onKeyDown={(e) => moveHandle(e, handle)}
						>
							<span />
						</button>
					)}
				</For>
			</Show>
			<Show when={props.tool === 'brush' && cursor()}>
				{(p) => (
					<div
						class="mask-cursor"
						classList={{ 'fine-cursor': diameter() < 18 }}
						style={{
							...position(p()),
							width: diameter() + 'px',
							height: diameter() + 'px',
						}}
					>
						<span style={{ inset: props.softness / 2 + '%' }} />
					</div>
				)}
			</Show>
		</div>
	)
}
