import { describe, expect, it } from 'vitest'
import {
	createToneMask,
	brushPixels,
	brushPercent,
	pixelCenter,
	orthogonal,
	moveGradient,
	resizeGradient,
	feather,
} from '@/editor/domain/tone_mask'
import type { MaskPoint, MaskStroke, ToneMask } from '@/editor/types/domain'
import { ToneMaskSchema } from '@/editor/types/schemas'
import { decodeUnknownEither } from '@/editor/types/schema_tools'
import { mapTones } from '@/editor/ui/tone_preview'
import { activeMask, localMean, localTone } from './local_tone'
import { MaskRaster, samplePlane } from './mask_raster'

const mask = createToneMask(0.23)
const stroke = (
	mode: MaskStroke['mode'],
	...points: MaskPoint[]
): MaskStroke => ({
	mode,
	size: 20,
	softness: 35,
	points,
})
const horizontal: ToneMask = { ...mask, start: [0.25, 0.5], end: [0.75, 0.5] }
const tap = stroke('protect', [0.2, 0.16])
const line = stroke('add', [0.15, 0.85], [0.85, 0.85])

describe('local tone mask', () => {
	it('locks Shift drags to the nearer photo axis in either direction', () => {
		const from: MaskPoint = [0.5, 0.5]
		const wide = { width: 2400, height: 600 }
		const tall = { width: 600, height: 2400 }
		expect(orthogonal(from, [0.65, 0.8], wide)).toEqual([0.65, 0.5])
		expect(orthogonal(from, [0.65, 0.8], tall)).toEqual([0.5, 0.8])
		expect(orthogonal(from, [0.15, 0.1], wide)).toEqual([0.15, 0.5])
		expect(orthogonal(from, [0.15, 0.1], tall)).toEqual([0.5, 0.1])
	})
	it('feathers from full to zero with a smooth midpoint and a reversible axis', () => {
		const field = new MaskRaster(101, 51).update(horizontal)
		expect(
			[0.1, 0.25, 0.5, 0.75, 0.9].map((u) =>
				Math.round(255 * samplePlane(field, u, 0.5))
			)
		).toEqual([255, 255, 128, 0, 0])
		const reverse = {
			...horizontal,
			start: horizontal.end,
			end: horizontal.start,
		}
		const original = field.data.slice()
		field.update(reverse)
		expect(
			original.every((n, i) => Math.abs(n + field.data[i]! - 255) <= 1)
		).toBe(true)
	})
	it('uses Euclidean pixel distances in a rectangular photo, including tilted gradients', () => {
		const field = new MaskRaster(200, 100).update({
			...mask,
			start: [0.25, 0.25],
			end: [0.5, 0.75],
		})
		expect(samplePlane(field, 0.375, 0.5)).toBeCloseTo(0.5, 2)
		expect(samplePlane(field, 0.45, 0.35)).toBeCloseTo(0.5, 2)
		expect(samplePlane(field, 0.45, 0.45)).toBeLessThan(0.4)
	})
	it('protects and adds with a round, feathered brush and no gaps between reported points', () => {
		const canvas = new MaskRaster(400, 200).update({
			...mask,
			strokes: [tap, line],
		})
		expect(samplePlane(canvas, 0.2, 0.16)).toBe(0)
		expect(samplePlane(canvas, 0.25, 0.16)).toBeGreaterThan(0.95)
		expect(samplePlane(canvas, 0.24, 0.16)).toBeCloseTo(
			samplePlane(canvas, 0.2, 0.24),
			2
		)
		expect(samplePlane(canvas, 0.24, 0.16)).toBeGreaterThan(0)
		expect(samplePlane(canvas, 0.24, 0.16)).toBeLessThan(1)
		expect(samplePlane(canvas, 0.5, 0.85)).toBe(1)
		expect(samplePlane(canvas, 0.5, 0.98)).toBe(0)
		const restore = stroke('add', [0.2, 0.16])
		expect(
			samplePlane(
				canvas.update({ ...mask, strokes: [tap, restore] }),
				0.2,
				0.16
			)
		).toBe(1)
		expect(
			samplePlane(
				canvas.update({ ...mask, strokes: [restore, tap] }),
				0.2,
				0.16
			)
		).toBe(0)
	})
	it('matches a full repaint after extending a stroke, changing tools, moving, undoing or branching', () => {
		const raster = new MaskRaster(115, 73)
		const extension = stroke(
			'protect',
			...tap.points,
			[0.7, 0.1],
			[0.5, 0.5]
		)
		const snapshots = [
			mask,
			{ ...mask, strokes: [tap] },
			{ ...mask, strokes: [extension, line] },
			{ ...mask, strokes: [extension, line, tap] },
			{ ...horizontal, strokes: [extension, line, tap] },
			{ ...mask, strokes: [extension, line, tap] },
			{ ...mask, strokes: [extension] },
			{ ...mask, strokes: [line] },
			{ ...horizontal, strokes: [line] },
			horizontal,
			mask,
		]
		for (const step of snapshots) {
			const expected = new MaskRaster(115, 73).update(step).data
			const incremental = raster.update(structuredClone(step)).data
			expect(incremental.every((n, i) => n === expected[i])).toBe(true)
		}
	})
	it('reuses only strokes from the shared prefix after undo and branch changes', () => {
		const raster = new MaskRaster(117, 81)
		const base = [
			tap,
			line,
			stroke('protect', [0.68, 0.4]),
			stroke('add', [0.45, 0.35]),
		]
		const extended = [
			...base.slice(0, 3),
			stroke('add', [0.45, 0.35], [0.56, 0.7]),
		]
		for (const strokes of [
			[...base, tap],
			base,
			[...base, line],
			[...base, line, tap],
			[...base, line],
			base,
			[...base, tap],
			base,
			extended,
			[...extended, line],
			extended,
			base,
			[line],
			[],
		]) {
			const step = { ...mask, strokes }
			const expected = new MaskRaster(117, 81).update(step).data
			expect(
				raster
					.update(structuredClone(step))
					.data.every((n, i) => n === expected[i])
			).toBe(true)
		}
	})
	it('keeps gradients on the image when dragging and changing feather at a boundary', () => {
		const photo = { width: 100, height: 100 }
		const moved = moveGradient(horizontal, 1, -1)
		expect(moved.start).toEqual([0.5, 0])
		expect(moved.end).toEqual([1, 0])
		expect(feather(resizeGradient(moved, 90, photo), photo)).toBeCloseTo(90)
		expect(resizeGradient(moved, 100, photo).start).toEqual([0, 0])
		for (const start of [
			[0, 0],
			[0.87, 0.98],
			[0.001, 0.99],
			[0.03, 0],
		] as const) {
			for (const size of [1, 10, 20, 99, 100]) {
				const next = resizeGradient({ ...mask, start }, size, photo)
				expect(decodeUnknownEither(ToneMaskSchema, next).ok).toBe(true)
				expect(feather(next, photo)).toBeCloseTo(size, 6)
			}
		}
	})
	it('preserves source-pixel distances in portrait, landscape and diagonal gradients', () => {
		for (const photo of [
			{ width: 1086, height: 1448 },
			{ width: 8000, height: 6000 },
			{ width: 4096, height: 332 },
		]) {
			for (const width of [1, 2, 7, 12, 108]) {
				const selection = resizeGradient(
					{ ...mask, start: [0.11, 0.24], end: [0.7, 0.46] },
					width,
					photo
				)
				expect(feather(selection, photo)).toBeCloseTo(width, 6)
				expect(brushPixels(brushPercent(width, photo), photo)).toBe(
					width
				)
			}
		}
	})
	it('targets one source pixel with brush-only mode and matches a cropped overlay', () => {
		const photo = { width: 2631, height: 1829 }
		const tap: MaskStroke = {
			mode: 'add',
			points: [pixelCenter([0.5, 0.5], photo)],
			size: brushPercent(1, photo),
			softness: 0,
		}
		const selection = { ...mask, gradient: false, strokes: [tap] }
		expect(decodeUnknownEither(ToneMaskSchema, selection).ok).toBe(true)
		const raster = new MaskRaster(photo.width, photo.height)
		raster.update(selection)
		expect(raster.data.reduce((a, b) => a + b, 0)).toBe(255)
		const center = 914 * photo.width + 1315
		expect(raster.data[center]).toBe(255)
		const crop = new MaskRaster(11, 11, {
			left: 1310,
			top: 909,
			fullWidth: photo.width,
			fullHeight: photo.height,
		})
		crop.update(selection)
		expect(crop.data[60]).toBe(255)
		expect(crop.data.reduce((a, b) => a + b, 0)).toBe(255)
		raster.update({ ...selection, gradient: true })
		expect(raster.data[0]).toBe(255)
		expect(raster.data[center]).toBe(255)
		raster.update({ ...selection, strokes: [] })
		expect(raster.data.some(Boolean)).toBe(false)
	})
	it('does not apply exposure or detail outside the mask or with the effect off', () => {
		expect(activeMask()).toBeUndefined()
		expect(activeMask({ ...mask, enabled: false })).toBeUndefined()
		expect(activeMask({ ...mask, detail: 0, exposure: 0 })).toBeUndefined()
		expect(mask.exposure).toBe(-27)
		expect(localTone(0.73, 0.46, 0, mask)).toBe(0.73)
		expect(localTone(0.5, 0.5, 1, mask)).toBeCloseTo(0.23)
		expect(localTone(0.5, 0.5, 0.5, mask)).toBeCloseTo(0.365)
		const detail = { ...mask, exposure: 0 }
		expect(localTone(0.54, 0.5, 1, detail)).toBeGreaterThan(0.54)
		expect(localTone(0.46, 0.5, 1, detail)).toBeLessThan(0.46)
		expect(localTone(0.502, 0.5, 1, detail)).toBeLessThan(0.502)
	})
	it('preserves constant tones at image edges, including a one-pixel dimension', () => {
		for (const [width, height] of [
			[1, 1],
			[288, 1],
			[1, 288],
			[62, 81],
		] as const) {
			const mean = localMean({
				width,
				height,
				data: new Uint8Array(width * height).fill(171),
			})
			expect(mean.data.every((n) => n === 171)).toBe(true)
			expect(samplePlane(mean, 0.5, 0)).toBeCloseTo(171 / 255)
		}
	})
	it('assigns thumbnail bands from masked luminance before applying an ordering', () => {
		const sample = {
			width: 100,
			height: 100,
			histogram: [],
			luminance: new Uint8Array(10000).fill(128),
		}
		const map = (selection?: ToneMask) =>
			mapTones(sample, 0.23, 1.2, 3, selection).bands
		const plain = map()
		expect(plain.every((n) => n === 2)).toBe(true)
		const masked = map({ ...mask, strokes: [tap, line] })
		expect(masked[1050]).toBe(1)
		expect(masked[1620]).toBe(2)
		expect(masked[8550]).toBe(1)
		expect(masked[9850]).toBe(2)
		expect(map({ ...mask, enabled: false })).toEqual(plain)
	})
})
