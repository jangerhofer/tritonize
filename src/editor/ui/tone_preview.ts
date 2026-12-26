import type { RGB, ToneMask } from '@/editor/types/domain'
import {
	activeMask,
	localMean,
	localTone,
	luminanceSample,
} from '@/editor/engine/local_tone'
import { MaskRaster, type Plane } from '@/editor/engine/mask_raster'

export interface ToneSample {
	width: number
	height: number
	histogram: readonly number[]
	luminance: Uint8Array
}

// Downsample once per image. Only the small thumbnails use this approximation.
// The main view and final exports still use the worker's full rendering pipeline.
export function sampleImage(image: HTMLImageElement): ToneSample {
	const { width, height, data: luminance } = luminanceSample(image)
	const bins = new Uint32Array(96)
	for (let i = 0; i < luminance.length; i++) {
		const bin = Math.floor((luminance[i]! * bins.length) / 256)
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

const fields = new WeakMap<ToneSample, { coverage: MaskRaster; mean: Plane }>()

// Compute the tone assignment once for all orderings of the current palette.
export function mapTones(
	sample: ToneSample,
	midpoint: number,
	strength: number,
	count: number,
	selection?: ToneMask
) {
	const lookup = Uint8Array.from({ length: 256 }, (_, i) =>
		toneIndex(i / 255, midpoint, strength, count)
	)
	const bands = new Uint8Array(sample.luminance.length)
	const mask = activeMask(selection)
	if (mask) {
		const { width, height, luminance } = sample
		let field = fields.get(sample)
		if (!field) {
			field = {
				coverage: new MaskRaster(width, height),
				mean: localMean({ width, height, data: luminance }),
			}
			fields.set(sample, field)
		}
		const weights = field.coverage.update(mask).data
		for (let i = 0; i < bands.length; i++) {
			const value = luminance[i]!
			bands[i] = weights[i]
				? toneIndex(
						localTone(
							value / 255,
							field.mean.data[i]! / 255,
							weights[i]! / 255,
							mask
						),
						midpoint,
						strength,
						count
					)
				: lookup[value]!
		}
	} else {
		for (let i = 0; i < bands.length; i++)
			bands[i] = lookup[sample.luminance[i]!]!
	}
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
