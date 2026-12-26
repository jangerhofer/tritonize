import type { MaskPoint, MaskStroke, ToneMask } from '@/editor/types/domain'

export type PhotoSize = { readonly width: number; readonly height: number }

export function createToneMask(midpoint: number, height = 1000): ToneMask {
	const half = Math.min(24, height) / (2 * height)
	const middle = Math.max(half, 0.42)
	// Aim for a midtone near 50% in the sky, even with a dark global look.
	return {
		enabled: true,
		start: [0.5, middle - half],
		end: [0.5, middle + half],
		exposure: Math.round((midpoint - 0.5) * 100),
		detail: 70,
		strokes: [],
	}
}

export function samePoint(a: MaskPoint, b: MaskPoint) {
	return a === b || (a[0] === b[0] && a[1] === b[1])
}

export function sameStroke(a: MaskStroke, b: MaskStroke) {
	return (
		a === b ||
		(a.mode === b.mode &&
			a.size === b.size &&
			a.softness === b.softness &&
			a.points.length === b.points.length &&
			a.points.every((p, i) => samePoint(p, b.points[i]!)))
	)
}

export function masksMatch(a: ToneMask | undefined, b: ToneMask | undefined) {
	return (
		a === b ||
		(!!a &&
			!!b &&
			a.enabled === b.enabled &&
			(a.gradient ?? true) === (b.gradient ?? true) &&
			a.exposure === b.exposure &&
			a.detail === b.detail &&
			samePoint(a.start, b.start) &&
			samePoint(a.end, b.end) &&
			(a.strokes === b.strokes ||
				(a.strokes.length === b.strokes.length &&
					a.strokes.every((s, i) => sameStroke(s, b.strokes[i]!)))))
	)
}

const clamp = (x: number, min: number, max: number) =>
	Math.max(min, Math.min(x, max))

export function centerOf(mask: ToneMask): MaskPoint {
	return [
		(mask.start[0] + mask.end[0]) / 2,
		(mask.start[1] + mask.end[1]) / 2,
	]
}

export function moveGradient(mask: ToneMask, dx: number, dy: number): ToneMask {
	const { start, end } = mask
	const movement = (i: 0 | 1, d: number) =>
		clamp(d, -Math.min(start[i], end[i]), 1 - Math.max(start[i], end[i]))
	const x = movement(0, dx)
	const y = movement(1, dy)
	return {
		...mask,
		start: [start[0] + x, start[1] + y],
		end: [end[0] + x, end[1] + y],
	}
}

// Mask geometry is stored relative to the photo. All controls use distances
// on the original pixel grid, independent of screen size and zoom.
export function feather(mask: ToneMask, photo: PhotoSize) {
	const { start, end } = mask
	return Math.hypot(
		(end[0] - start[0]) * photo.width,
		(end[1] - start[1]) * photo.height
	)
}

export function maxFeather(mask: ToneMask, photo: PhotoSize) {
	const { start, end } = mask
	const span = Math.max(
		Math.abs(end[0] - start[0]),
		Math.abs(end[1] - start[1])
	)
	return Math.max(1, Math.floor(feather(mask, photo) / span + 1e-8))
}

export function resizeGradient(
	mask: ToneMask,
	pixels: number,
	photo: PhotoSize
): ToneMask {
	const center = centerOf(mask)
	const ratio =
		clamp(pixels, 1, maxFeather(mask, photo)) / (2 * feather(mask, photo))
	const axis = (i: 0 | 1) => {
		const half = clamp((mask.end[i] - mask.start[i]) * ratio, -0.5, 0.5)
		const c = clamp(center[i], Math.abs(half), 1 - Math.abs(half))
		return [c - half, c + half] as const
	}
	const x = axis(0),
		y = axis(1)
	return { ...mask, start: [x[0], y[0]], end: [x[1], y[1]] }
}

export function brushPercent(pixels: number, photo: PhotoSize) {
	return (100 * pixels) / Math.min(photo.width, photo.height)
}

export function brushPixels(size: number, photo: PhotoSize) {
	return Math.max(
		1,
		Math.round((size * Math.min(photo.width, photo.height)) / 100)
	)
}

export function pixelCenter([x, y]: MaskPoint, photo: PhotoSize): MaskPoint {
	const snap = (value: number, length: number) =>
		(clamp(Math.floor(value * length), 0, length - 1) + 0.5) / length
	return [snap(x, photo.width), snap(y, photo.height)]
}

// Choose the nearest axis by actual distance, even on very wide or tall photos.
export function orthogonal(
	origin: MaskPoint,
	tip: MaskPoint,
	photo: PhotoSize
): MaskPoint {
	return Math.abs(tip[0] - origin[0]) * photo.width >=
		Math.abs(tip[1] - origin[1]) * photo.height
		? [tip[0], origin[1]]
		: [origin[0], tip[1]]
}
