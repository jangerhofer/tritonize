import { samePoint, sameStroke } from '@/editor/domain/tone_mask'
import type { MaskStroke, ToneMask } from '@/editor/types/domain'

export interface Plane {
	readonly width: number
	readonly height: number
	readonly data: Uint8Array
}

// The overlay can rasterize just the visible part of a zoomed photo.
export interface RasterArea {
	readonly left: number
	readonly top: number
	readonly fullWidth: number
	readonly fullHeight: number
}

export function fitPlane(width: number, height: number, limit: number) {
	const scale = Math.min(1, limit / Math.max(width, height))
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
	}
}

function smooth(t: number) {
	return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
}

function gradient(plane: MaskRaster, mask: ToneMask) {
	const { width, height, data, area } = plane
	if (mask.gradient === false) {
		data.fill(0)
		return
	}
	const x0 = mask.start[0] * area.fullWidth - area.left,
		y0 = mask.start[1] * area.fullHeight - area.top
	const dx = (mask.end[0] - mask.start[0]) * area.fullWidth,
		dy = (mask.end[1] - mask.start[1]) * area.fullHeight
	// Project pixel centers onto the gradient axis in photo space, so a
	// diagonal stays perpendicular to the guide on non-square images.
	const denom = Math.max(1e-12, dx * dx + dy * dy)
	for (let y = 0; y < height; y++) {
		const row = (y + 0.5 - y0) * dy
		const offset = y * width
		if (dx === 0) {
			data.fill(
				Math.round(255 * (1 - smooth(row / denom))),
				offset,
				offset + width
			)
			continue
		}
		for (let x = 0; x < width; x++) {
			const t = ((x + 0.5 - x0) * dx + row) / denom
			data[offset + x] = Math.round(255 * (1 - smooth(t)))
		}
	}
}

// Any sequence of Protect (min) and Add (max) strokes is a clamp per pixel.
// Remember both bounds so moving the gradient doesn't replay the entire path.
type BrushBounds = { low: Uint8Array; high: Uint8Array }

// Rasterize the swept disk, including taps. Min/max makes soft edges stable
// even when a stylus reports hundreds of overlapping points per second.
function paint(
	plane: MaskRaster,
	bounds: BrushBounds | undefined,
	stroke: MaskStroke,
	first = 0
) {
	const { width, height, data, area } = plane
	const low = bounds?.low ?? data,
		high = bounds?.high ?? data
	const { points, size, softness, mode } = stroke
	const radius = Math.max(
		0.5,
		(Math.min(area.fullWidth, area.fullHeight) * size) / 200
	)
	const fade = Math.max(1, (radius * softness) / 100)
	const outer = Math.max(radius, fade / 2) + 0.5
	const r2 = outer * outer
	const core = Math.max(0, outer - fade) ** 2
	const protect = mode === 'protect'
	for (let i = first; i < points.length; i++) {
		const a = points[Math.max(0, i - 1)]!,
			b = points[i]!
		const ax = a[0] * area.fullWidth - area.left,
			ay = a[1] * area.fullHeight - area.top
		const bx = b[0] * area.fullWidth - area.left,
			by = b[1] * area.fullHeight - area.top
		const dx = bx - ax,
			dy = by - ay
		const inv = 1 / (dx * dx + dy * dy || 1)
		const left = Math.max(0, Math.floor(Math.min(ax, bx) - outer))
		const right = Math.min(width, Math.ceil(Math.max(ax, bx) + outer))
		const top = Math.max(0, Math.floor(Math.min(ay, by) - outer))
		const bottom = Math.min(height, Math.ceil(Math.max(ay, by) + outer))
		if (left >= right || top >= bottom) continue
		for (let y = top; y < bottom; y++) {
			const py = y + 0.5 - ay
			for (let x = left; x < right; x++) {
				const index = y * width + x
				if (protect ? high[index] === 0 : low[index] === 255) continue
				const px = x + 0.5 - ax
				const projection = px * dx + py * dy
				// The preceding segment already covered the starting cap.
				if (i > 0 && projection <= 0) continue
				const t = Math.min(1, projection * inv)
				const u = px - t * dx,
					v = py - t * dy
				const d2 = u * u + v * v
				if (d2 >= r2) continue
				const strength =
					d2 <= core
						? 255
						: Math.round(
								255 * smooth((outer - Math.sqrt(d2)) / fade)
							)
				if (protect) {
					if (bounds) {
						high[index] = Math.min(high[index]!, 255 - strength)
						low[index] = Math.min(low[index]!, 255 - strength)
					}
					data[index] = Math.min(data[index]!, 255 - strength)
				} else {
					if (bounds) {
						high[index] = Math.max(high[index]!, strength)
						low[index] = Math.max(low[index]!, strength)
					}
					data[index] = Math.max(data[index]!, strength)
				}
			}
		}
	}
}

// One reusable, bounded coverage texture per rendering surface. Values are
// consumed synchronously. Appending a stroke only touches its new segments.
export class MaskRaster implements Plane {
	readonly data: Uint8Array
	private previous?: ToneMask
	private brush?: BrushBounds
	private checkpoint: (BrushBounds & { count: number }) | undefined

	constructor(
		readonly width: number,
		readonly height: number,
		readonly area: RasterArea = {
			left: 0,
			top: 0,
			fullWidth: width,
			fullHeight: height,
		}
	) {
		this.data = new Uint8Array(width * height)
	}

	update(mask: ToneMask) {
		const old = this.previous
		this.previous = mask
		const prev = old?.strokes ?? [],
			next = mask.strokes
		let i = 0,
			first = 0
		while (
			i < prev.length &&
			i < next.length &&
			sameStroke(prev[i]!, next[i]!)
		)
			i++
		if (i === prev.length - 1 && i < next.length) {
			const a = prev[i]!,
				b = next[i]!
			if (
				a.mode === b.mode &&
				a.size === b.size &&
				a.softness === b.softness &&
				a.points.length < b.points.length &&
				a.points.every((p, j) => samePoint(p, b.points[j]!))
			)
				first = a.points.length
		}
		const changed =
			!old ||
			(old.gradient ?? true) !== (mask.gradient ?? true) ||
			!samePoint(old.start, mask.start) ||
			!samePoint(old.end, mask.end)
		// Keep large originals to one byte per pixel. When the gradient
		// changes these reapply the brush paths at native resolution.
		const cache = this.data.length <= 4 * 1024 * 1024
		const repaint = (i < prev.length && !first) || (changed && !cache)
		if (this.checkpoint && this.checkpoint.count > i)
			this.checkpoint = undefined
		if (repaint) {
			first = 0
			// Undo, cancel, or replace the most recent stroke without replaying
			// a long drawing. Only reuse a checkpoint from the shared prefix.
			const saved = this.checkpoint
			if (saved) {
				i = saved.count
				this.brush!.low.set(saved.low)
				this.brush!.high.set(saved.high)
			} else {
				i = 0
				this.brush?.low.fill(0)
				this.brush?.high.fill(255)
			}
		}
		if (changed || repaint) {
			gradient(this, mask)
			if (this.brush && (i || first)) {
				const { low, high } = this.brush
				for (let p = 0; p < this.data.length; p++)
					this.data[p] = Math.max(
						low[p]!,
						Math.min(high[p]!, this.data[p]!)
					)
			}
		}
		if (i < next.length) {
			if (cache)
				this.brush ??= {
					low: new Uint8Array(this.data.length),
					high: new Uint8Array(this.data.length).fill(255),
				}
			for (; i < next.length; i++) {
				// Keep at most one snapshot, only once the drawing has grown.
				if (this.brush && !first && i >= 4 && i === next.length - 1) {
					this.checkpoint ??= {
						count: i,
						low: new Uint8Array(this.data.length),
						high: new Uint8Array(this.data.length),
					}
					this.checkpoint.count = i
					this.checkpoint.low.set(this.brush.low)
					this.checkpoint.high.set(this.brush.high)
				}
				paint(this, this.brush, next[i]!, first)
				first = 0
			}
		}
		return this
	}
}

// Same pixel-center convention as a clamped WebGL texture with LINEAR filtering.
export function samplePlane(plane: Plane, u: number, v: number) {
	const { width, height, data } = plane
	const x = Math.max(0, Math.min(width - 1, u * width - 0.5))
	const y = Math.max(0, Math.min(height - 1, v * height - 0.5))
	const left = Math.floor(x),
		top = Math.floor(y)
	const x1 = Math.min(left + 1, width - 1),
		y1 = Math.min(top + 1, height - 1)
	const fx = x - left,
		fy = y - top
	const a =
		data[top * width + left]! * (1 - fx) + data[top * width + x1]! * fx
	const b = data[y1 * width + left]! * (1 - fx) + data[y1 * width + x1]! * fx
	return (a * (1 - fy) + b * fy) / 255
}
