import type { ToneMask } from '@/editor/types/domain'
import { fitPlane, MaskRaster, type Plane } from './mask_raster'

// A small luminance guide supplies local contrast at a consistent scene scale.
// Two box passes give a tent kernel without blurring the full-resolution photo.
export function localMean({ width, height, data }: Plane): Plane {
	const radius = Math.max(1, Math.round(Math.max(width, height) * 0.01))
	const values = Float32Array.from(data)
	const temp = new Float32Array(values.length)
	function pass(
		input: Float32Array,
		output: Float32Array,
		length: number,
		lines: number,
		step: number,
		jump: number
	) {
		for (let i = 0; i < lines; i++) {
			const start = i * jump
			let sum = 0
			for (let j = 0; j < Math.min(length, radius); j++)
				sum += input[start + j * step]!
			for (let j = 0; j < length; j++) {
				if (j + radius < length)
					sum += input[start + (j + radius) * step]!
				if (j > radius) sum -= input[start + (j - radius - 1) * step]!
				output[start + j * step] =
					sum /
					(Math.min(length, j + radius + 1) - Math.max(0, j - radius))
			}
		}
	}
	for (let i = 0; i < 2; i++) {
		pass(values, temp, width, height, 1, width)
		pass(temp, values, height, width, width, 1)
	}
	return { width, height, data: Uint8Array.from(values, Math.round) }
}

export function luminanceSample(image: HTMLImageElement | ImageBitmap): Plane {
	const { width, height } = fitPlane(
		'naturalWidth' in image ? image.naturalWidth : image.width,
		'naturalHeight' in image ? image.naturalHeight : image.height,
		288
	)
	const canvas = new OffscreenCanvas(width, height)
	const context = canvas.getContext('2d', {
		alpha: false,
		willReadFrequently: true,
	})
	if (!context) throw new Error('Canvas is unavailable.')
	context.imageSmoothingQuality = 'high'
	context.drawImage(image, 0, 0, width, height)
	const rgba = context.getImageData(0, 0, width, height).data
	const data = new Uint8Array(width * height)
	for (let i = 0; i < data.length; i++) {
		const j = i * 4
		data[i] = Math.round(
			rgba[j]! * 0.299 + rgba[j + 1]! * 0.587 + rgba[j + 2]! * 0.114
		)
	}
	return { width, height, data }
}

export function activeMask(mask?: ToneMask) {
	return mask?.enabled && (mask.exposure || mask.detail) ? mask : undefined
}

// Match the shader. Suppress fine noise below about two luma levels.
// Roll off the detail boost on high-contrast edges to avoid halos.
// Exposure is expressed in points of normalized luminance, before quantizing.
export function localTone(
	gray: number,
	mean: number,
	weight: number,
	mask: ToneMask
) {
	const delta = gray - mean
	const d = delta / 0.068
	const t = Math.max(0, Math.min(1, (Math.abs(delta) - 0.006) / 0.019))
	const gain = 1.25 * t * t * (3 - 2 * t) - 0.25
	const detail = ((mask.detail / 25) * delta * gain) / (1 + d * d)
	return gray + weight * (mask.exposure / 100 + detail)
}

const fields = new WeakMap<ImageBitmap, { coverage: MaskRaster; mean: Plane }>()

export function maskFields(source: ImageBitmap, mask: ToneMask) {
	let field = fields.get(source)
	if (!field) {
		field = {
			// The coverage texture must have a texel for every source pixel.
			coverage: new MaskRaster(source.width, source.height),
			mean: localMean(luminanceSample(source)),
		}
		fields.set(source, field)
	}
	field.coverage.update(mask)
	return field
}
