import { describe, expect, it } from 'vitest'
import { createEditorGraphState } from '@/editor/domain/history'
import { createAssetId } from '@/editor/domain/ids'
import { createToneMask } from '@/editor/domain/tone_mask'
import {
	createEditHistory,
	currentStep,
	historyRows,
	navigateHistory,
	recordEdit,
	withoutMask,
	renderParams,
	type Edit,
} from '@/editor/domain/edit_history'
import {
	restoreSession,
	sessionHeader,
	sessionRecord,
	type EditSession,
} from './edit_session'

function fixture() {
	const basis = [
		[1, 2, 3],
		[44, 55, 66],
		[210, 220, 230],
	] as const
	const edit: Edit = {
		basis,
		colors: basis,
		sigmoidMidpoint: 0.46,
		sigmoidStrength: 1.15,
		limit: 9,
		depth: 6,
	}
	const sourceId = createAssetId()
	const root = createEditHistory(
		createEditorGraphState({ assetId: sourceId, width: 640, height: 480 }),
		edit
	)
	const first = recordEdit(
		root,
		{ ...edit, colors: [...basis].reverse() },
		'Variant 6',
		'Colors'
	)
	const second = recordEdit(
		first,
		{ ...edit, limit: 7, depth: 3 },
		'Limit',
		'7 variants'
	)
	const fork = recordEdit(
		navigateHistory(second, 'undo'),
		{ ...edit, sigmoidMidpoint: 0.78 },
		'Midpoint',
		'0.78'
	)
	const leaf = navigateHistory(fork, currentStep(second).id)
	const history = navigateHistory(leaf, root.graph.document.rootNodeId)
	const file = {
		bytes: new Uint8Array([22, 0, 227]).buffer,
		type: 'image/png',
		lastModified: 123,
	}
	const session: EditSession = {
		file,
		name: 'Lenna.png',
		history,
		mode: 'filtered',
		historyOpen: true,
		tab: 'Tone',
	}
	const records = Array.from(history.steps.values(), (step) => ({
		step,
		node: history.graph.nodes.get(step.id)!,
	}))
	return structuredClone({
		session,
		header: sessionHeader(session, 'r1'),
		records,
		asset: { sourceId, file },
	})
}

describe('saved editing session', () => {
	it('stores each brush path once, retaining the correct parent on alternate branches', () => {
		const { session, asset } = fixture()
		const start = currentStep(session.history).edit
		const mask = createToneMask(0.5)
		const a = {
			mode: 'protect',
			size: 15,
			softness: 35,
			points: [
				[0.2, 0.2],
				[0.3, 0.4],
			],
		} as const
		const b = { ...a, mode: 'add' } as const
		const painted = recordEdit(
			session.history,
			{ ...start, mask: { ...mask, strokes: [a] } },
			'Protect',
			''
		)
		const more = recordEdit(
			painted,
			{ ...start, mask: { ...mask, strokes: [a, b] } },
			'Add',
			''
		)
		const moved = recordEdit(
			more,
			{ ...start, mask: { ...mask, strokes: [a, b], exposure: -8 } },
			'Exposure',
			''
		)
		const fork = recordEdit(
			navigateHistory(moved, currentStep(painted).id),
			{ ...start, mask: { ...mask, strokes: [a, a] } },
			'Protect',
			''
		)
		const cleared = recordEdit(fork, { ...start, mask }, 'Clear', '')
		const records = Array.from(cleared.steps.values(), (step) =>
			sessionRecord(cleared, step)
		)
		expect(
			records.slice(-5).map((r) => r.step.edit.mask?.strokes.length)
		).toEqual([1, 1, 0, 1, 0])
		const header = sessionHeader({ ...session, history: cleared }, 'r3')
		const restored = restoreSession(
			header,
			JSON.parse(JSON.stringify(records)),
			asset
		)
		expect(restored.history).toEqual(cleared)
		const first = restored.history.steps.get(currentStep(painted).id)!.edit
			.mask!.strokes[0]
		expect(
			restored.history.steps.get(currentStep(fork).id)!.edit.mask!
				.strokes[0]
		).toBe(first)
		const invalid = records.map((r) =>
			r.step.id === currentStep(fork).id
				? { ...r, inheritedStrokes: 2 }
				: r
		)
		expect(() => restoreSession(header, invalid, asset)).toThrow(
			'Invalid brush history'
		)
	})

	it('keeps the mask on its own branch through save, reload, undo and removal', () => {
		const { session, asset } = fixture()
		const start = currentStep(session.history).edit
		const selection = createToneMask(start.sigmoidMidpoint)
		const gradient = recordEdit(
			session.history,
			{ ...start, mask: selection },
			'Added mask',
			''
		)
		const mask = {
			...selection,
			strokes: [
				{
					mode: 'protect',
					size: 12,
					softness: 55,
					points: [
						[0.2, 0.3],
						[0.4, 0.55],
					],
				},
			],
		} as const
		const brushed = recordEdit(
			gradient,
			{ ...start, mask },
			'Protected area',
			''
		)
		const step = currentStep(brushed)
		expect(
			recordEdit(brushed, structuredClone(step.edit), 'Duplicate', '')
		).toBe(brushed)
		const fork = recordEdit(
			navigateHistory(brushed, 'undo'),
			{ ...start, mask: { ...selection, enabled: false } },
			'Disabled mask',
			''
		)
		const header = sessionHeader({ ...session, history: fork }, 'r3')
		const records = Array.from(fork.steps.values(), (step) => ({
			step,
			node: fork.graph.nodes.get(step.id),
		}))
		const reopened = restoreSession(header, structuredClone(records), asset)
		expect(currentStep(reopened.history).edit.mask?.enabled).toBe(false)
		const selected = navigateHistory(reopened.history, step.id)
		expect(currentStep(selected).edit.mask).toEqual(mask)
		expect(selected.graph.nodes.get(step.id)?.op).toEqual({
			type: 'tritonizer',
			params: renderParams(step.edit),
		})
		expect(
			renderParams(step.edit, [...start.colors].reverse()).mask
		).toEqual(mask)
		expect(
			currentStep(navigateHistory(selected, 'undo')).edit.mask
		).toEqual(selection)
		expect(withoutMask(currentStep(selected).edit)).toEqual(start)
	})

	it('rejects invalid mask geometry, brush parameters and paths in stored edits', () => {
		const { header, records, asset } = fixture()
		const { node, step } = records[1]!
		const mask = createToneMask(0.5)
		const stroke = { mode: 'add', size: 12, softness: 31, points: [[0, 1]] }
		for (const invalid of [
			{ end: mask.start },
			{ end: [0, 1.01] },
			{ exposure: -150 },
			{ detail: NaN },
			{ strokes: [{ ...stroke, size: 0 }] },
			{ strokes: [{ ...stroke, points: [] }] },
			{ strokes: [{ ...stroke, points: [[0, Infinity]] }] },
			{ strokes: [{ ...stroke, mode: 'bogus' }] },
		]) {
			const bad = {
				node,
				step: {
					...step,
					edit: { ...step.edit, mask: { ...mask, ...invalid } },
				},
			}
			expect(() =>
				restoreSession(
					header,
					[records[0], bad, ...records.slice(2)],
					asset
				)
			).toThrow()
		}
	})

	it('rebuilds chronological order, the selected branch and redo path from unsorted nodes', () => {
		const { session, header, records, asset } = fixture()
		const restored = restoreSession(header, [...records].reverse(), asset)
		expect(restored).toEqual(session)
		const { history } = restored
		expect(historyRows(history.steps).branches).toBe(2)
		expect([...history.steps.keys()]).toEqual([
			...session.history.steps.keys(),
		])
		const variant = navigateHistory(history, 'redo')
		expect(currentStep(variant).edit.colors).toEqual(
			[...currentStep(variant).edit.basis].reverse()
		)
		expect(currentStep(navigateHistory(variant, 'redo')).index).toBe(2)
		const fork = navigateHistory(variant, records[3]!.step.id)
		expect(currentStep(fork).edit.sigmoidMidpoint).toBe(0.78)
		expect(currentStep(navigateHistory(fork, 'undo')).index).toBe(1)
	})

	it('uses the sample only by explicit reference, never by filename', () => {
		const { session, header, records, asset } = fixture()
		const sample = { ...session, file: null }
		expect(
			restoreSession(sessionHeader(sample, 'r2'), records, undefined)
		).toEqual(sample)
		expect(() => restoreSession(header, records, undefined)).toThrow(
			'Missing original photo'
		)
		expect(() =>
			restoreSession(header, records, {
				...asset,
				sourceId: createAssetId(),
			})
		).toThrow('Missing original photo')
		expect(() =>
			restoreSession(header, records, {
				...asset,
				file: { ...asset.file, bytes: new ArrayBuffer(0) },
			})
		).toThrow('Missing original photo')
	})

	it('rejects incomplete, unsupported and out-of-range snapshots', () => {
		const { header, records, asset } = fixture()
		expect(() => restoreSession(header, records.slice(1), asset)).toThrow(
			'Incomplete edit history'
		)
		expect(() =>
			restoreSession({ ...header, schemaVersion: 2 }, records, asset)
		).toThrow()
		const { node, step } = records[1]!
		records[1] = {
			node,
			step: { ...step, edit: { ...step.edit, depth: 100 } },
		}
		expect(() => restoreSession(header, records, asset)).toThrow()
	})

	it('rejects cycles, missing edits and jumps between siblings before traversing a graph', () => {
		const { header, records, asset } = fixture()
		const child = records[1]!.step.id
		const sibling = records[3]!.step.id
		expect(() =>
			restoreSession(
				{ ...header, preferred: new Map([[child, child]]) },
				records,
				asset
			)
		).toThrow('Invalid branch')
		expect(() =>
			restoreSession(
				{ ...header, redoStack: [...header.redoStack, sibling] },
				records,
				asset
			)
		).toThrow('Invalid redo path')
		const { node, step } = records[1]!
		records[1] = {
			node: { ...node, parentId: sibling },
			step: { ...step, parentId: sibling },
		}
		expect(() => restoreSession(header, records, asset)).toThrow(
			'Invalid history step'
		)
	})
})
