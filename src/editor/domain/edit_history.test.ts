import { describe, expect, it } from 'vitest'
import { createEditorGraphState, getNodePath } from './history'
import { createAssetId } from './ids'
import {
	createEditHistory,
	currentStep,
	historyRows,
	navigateHistory,
	recordEdit,
	type Edit,
	type EditHistory,
} from './edit_history'

const basis = [
	[1, 2, 3],
	[4, 5, 6],
	[7, 8, 9],
] as const
const start: Edit = {
	colors: basis,
	basis,
	sigmoidMidpoint: 0.46,
	sigmoidStrength: 1.15,
	limit: 9,
	depth: 6,
}

function createHistory(edit = start) {
	return createEditHistory(
		createEditorGraphState({
			assetId: createAssetId(),
			width: 640,
			height: 480,
		}),
		edit
	)
}

function moveMidpoint(history: EditHistory, value: number) {
	return recordEdit(
		history,
		{ ...currentStep(history).edit, sigmoidMidpoint: value },
		'Midpoint',
		String(value)
	)
}

describe('photo edit history', () => {
	it('keeps siblings and their descendants when a user edits after undo', () => {
		const first = moveMidpoint(createHistory(), 0.2)
		const second = moveMidpoint(first, 0.3)
		const third = moveMidpoint(second, 0.4)
		const earlier = navigateHistory(navigateHistory(third, 'undo'), 'undo')
		const fork = moveMidpoint(earlier, 0.9)
		expect(fork.graph.nodes.size).toBe(5)
		expect(currentStep(fork).parentId).toBe(currentStep(first).id)
		expect(fork.graph.redoStack).toEqual([])
		const restored = navigateHistory(fork, currentStep(third).id)
		expect(currentStep(restored).edit).toEqual(currentStep(third).edit)
		expect(currentStep(navigateHistory(restored, 'undo')).id).toBe(
			currentStep(second).id
		)
		expect(getNodePath(restored.graph)).toHaveLength(4)
		expect(getNodePath(fork.graph)).toHaveLength(3)
	})

	it('redoes the selected path through multiple forks after a jump to the start', () => {
		const a = moveMidpoint(createHistory(), 0.1)
		const b = moveMidpoint(a, 0.2)
		const c = moveMidpoint(b, 0.3)
		const d = moveMidpoint(navigateHistory(c, currentStep(b).id), 0.4)
		const e = moveMidpoint(navigateHistory(d, currentStep(a).id), 0.5)
		for (const leaf of [e, c, d]) {
			let cursor = navigateHistory(e, currentStep(leaf).id)
			cursor = navigateHistory(cursor, e.graph.document.rootNodeId)
			expect(navigateHistory(cursor, 'undo')).toBe(cursor)
			for (const node of getNodePath(leaf.graph).slice(1)) {
				cursor = navigateHistory(cursor, 'redo')
				expect(currentStep(cursor).id).toBe(node.id)
			}
			expect(navigateHistory(cursor, 'redo')).toBe(cursor)
		}
	})

	it('displays descendants under the right parent even if edits arrive out of order', () => {
		const a = moveMidpoint(createHistory(), 0.1)
		const b = moveMidpoint(a, 0.2)
		const c = moveMidpoint(navigateHistory(b, currentStep(a).id), 0.3)
		const d = moveMidpoint(navigateHistory(c, currentStep(b).id), 0.4)
		const e = moveMidpoint(navigateHistory(d, currentStep(b).id), 0.5)
		const { rows, branches } = historyRows(e.steps)
		expect(branches).toBe(3)
		expect(rows.map((r) => r.step.index)).toEqual([0, 1, 2, 4, 5, 3])
		expect(rows.map((r) => r.level)).toEqual([0, 0, 1, 2, 2, 1])
		expect(rows.map((r) => r.guides)).toEqual([
			[],
			[],
			[0],
			[0, 1],
			[0],
			[],
		])
		expect(rows.filter((r) => r.fork).map((r) => r.step.parentId)).toEqual([
			currentStep(a).id,
			currentStep(b).id,
			currentStep(b).id,
			currentStep(a).id,
		])
	})

	it('restores variant order, basis, tone, limit and depth together, skipping equal snapshots', () => {
		const initial = createHistory()
		const next = {
			...start,
			colors: [...basis].reverse(),
			sigmoidStrength: 1.75,
			limit: 6,
			depth: 3,
		}
		const variant = recordEdit(initial, next, 'Variant 6', 'Preset')
		const copy = { ...next, colors: [...next.colors], basis: [...basis] }
		expect(recordEdit(variant, copy, 'No change', '')).toBe(variant)
		const reset = recordEdit(variant, start, 'Reset', '')
		expect(currentStep(navigateHistory(reset, 'undo')).edit).toEqual(next)
		const differentLimit = recordEdit(
			variant,
			{ ...next, limit: 3 },
			'Limit',
			'3 variants'
		)
		expect(differentLimit.steps.size).toBe(3)
		const newPhoto = createHistory(next)
		expect(newPhoto.steps.size).toBe(1)
		expect(navigateHistory(newPhoto, currentStep(variant).id)).toBe(
			newPhoto
		)
	})

	it('keeps the starting look available beyond sixty edits without indenting the chain', () => {
		let cursor = createHistory()
		for (let i = 1; i <= 120; i++)
			cursor = moveMidpoint(cursor, i % 2 ? 0.1 : 0.9)
		const { rows, branches } = historyRows(cursor.steps)
		expect(branches).toBe(1)
		expect(rows).toHaveLength(121)
		expect(rows.every((row) => row.level === 0)).toBe(true)
		expect(
			currentStep(
				navigateHistory(cursor, cursor.graph.document.rootNodeId)
			).edit
		).toEqual(start)
	})
})
