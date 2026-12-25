import type { RGB } from '@/editor/types/domain'

export interface ToneSample {
	width: number
	height: number
	histogram: readonly number[]
	luminance: Uint8Array
}

// Downsample once per image. Only the small thumbnails use this approximation.
// The main view and final exports still use the worker's full rendering pipeline.
export function sampleImage(image: HTMLImageElement): ToneSample {
	const scale = Math.min(
		1,
		288 / Math.max(image.naturalWidth, image.naturalHeight)
	)
	const width = Math.max(1, Math.round(image.naturalWidth * scale))
	const height = Math.max(1, Math.round(image.naturalHeight * scale))
	const surface = document.createElement('canvas')
	surface.width = width
	surface.height = height
	const context = surface.getContext('2d', {
		willReadFrequently: true,
		alpha: false,
	})
	if (!context) throw new Error('Canvas is unavailable.')
	context.imageSmoothingQuality = 'high'
	context.drawImage(image, 0, 0, width, height)
	const pixels = context.getImageData(0, 0, width, height).data
	const luminance = new Uint8Array(width * height)
	const bins = new Uint32Array(96)
	for (let i = 0; i < luminance.length; i++) {
		const offset = i * 4
		const value = Math.round(
			pixels[offset]! * 0.299 +
				pixels[offset + 1]! * 0.587 +
				pixels[offset + 2]! * 0.114
		)
		luminance[i] = value
		const bin = Math.floor((value * bins.length) / 256)
		bins[bin] = bins[bin]! + 1
	}
	const peak = Math.max(...bins, 1)
	const histogram = Array.from(bins, (n) => Math.sqrt(n / peak))
	return { width, height, luminance, histogram }
}

export function toneIndex(
	luminance: number,
	midpoint: number,
	strength: number,
	count: number
): number {
	const threshold =
		1 /
		(1 +
			Math.exp(
				-(luminance - midpoint) / Math.max(0.01, 0.125 * strength)
			))
	return Math.min(count - 1, Math.floor(threshold * count))
}

// Compute the tone assignment once for all orderings of the current palette.
export function mapTones(
	sample: ToneSample,
	midpoint: number,
	strength: number,
	count: number
) {
	const lookup = Uint8Array.from({ length: 256 }, (_, i) =>
		toneIndex(i / 255, midpoint, strength, count)
	)
	const bands = new Uint8Array(sample.luminance.length)
	for (let i = 0; i < bands.length; i++)
		bands[i] = lookup[sample.luminance[i]!]!
	return { bands, width: sample.width, height: sample.height }
}

const imageBuffers = new WeakMap<HTMLCanvasElement, ImageData>()

export function drawVariant(
	canvas: HTMLCanvasElement,
	map: ReturnType<typeof mapTones>,
	colors: readonly RGB[]
) {
	if (canvas.width !== map.width) canvas.width = map.width
	if (canvas.height !== map.height) canvas.height = map.height
	const context = canvas.getContext('2d')
	if (!context) return
	let image = imageBuffers.get(canvas)
	if (!image || image.width !== map.width || image.height !== map.height) {
		image = context.createImageData(map.width, map.height)
		imageBuffers.set(canvas, image)
	}
	const data = image.data
	for (let i = 0; i < map.bands.length; i++) {
		const color = colors[map.bands[i]!]!
		const offset = i * 4
		data[offset] = color[0]
		data[offset + 1] = color[1]
		data[offset + 2] = color[2]
		data[offset + 3] = 255
	}
	context.putImageData(image, 0, 0)
}
