import { describe, expect, it } from 'vitest'
import { createEditorGraphState } from '@/editor/domain/history'
import { createAssetId } from '@/editor/domain/ids'
import {
	createEditHistory,
	currentStep,
	historyRows,
	navigateHistory,
	recordEdit,
	type Edit,
} from '@/editor/domain/edit_history'
import { restoreSession, sessionHeader, type EditSession } from './edit_session'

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
