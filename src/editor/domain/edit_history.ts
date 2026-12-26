import type { NodeId, RGB, TritonizerParams } from '@/editor/types/domain'
import { masksMatch } from './tone_mask'
import {
	applyOperation,
	checkout,
	getNodePath,
	redo,
	undo,
	type EditorGraphState,
} from './history'

// Each step is a complete filter configuration. Replaying every ancestor
// would apply the filter repeatedly to an already quantized image.
export interface Edit extends TritonizerParams {
	readonly basis: readonly RGB[]
	readonly limit: number
	readonly depth: number
}

export interface EditStep {
	readonly id: NodeId
	readonly parentId: NodeId | null
	readonly index: number
	readonly edit: Edit
	readonly label: string
	readonly detail: string
}

export interface EditHistory {
	readonly graph: EditorGraphState
	readonly steps: ReadonlyMap<NodeId, EditStep>
	// Remember the last path through each fork when a user jumps to an ancestor.
	readonly preferred: ReadonlyMap<NodeId, NodeId>
}

export function palettesMatch(a: readonly RGB[], b: readonly RGB[]): boolean {
	return (
		a === b ||
		(a.length === b.length &&
			a.every((rgb, i) =>
				rgb.every((channel, j) => b[i]?.[j] === channel)
			))
	)
}

export function sameEdit(a: Edit, b: Edit): boolean {
	return (
		a === b ||
		(a.sigmoidMidpoint === b.sigmoidMidpoint &&
			a.sigmoidStrength === b.sigmoidStrength &&
			a.limit === b.limit &&
			a.depth === b.depth &&
			masksMatch(a.mask, b.mask) &&
			palettesMatch(a.colors, b.colors) &&
			palettesMatch(a.basis, b.basis))
	)
}

export function withoutMask({ mask: _mask, ...edit }: Edit): Edit {
	return edit
}

export function renderParams(
	edit: Edit,
	colors = edit.colors
): TritonizerParams {
	const { sigmoidMidpoint, sigmoidStrength, mask } = edit
	return { colors, sigmoidMidpoint, sigmoidStrength, ...(mask && { mask }) }
}

export function createEditHistory(
	graph: EditorGraphState,
	edit: Edit
): EditHistory {
	const id = graph.document.rootNodeId
	const first: EditStep = {
		id,
		parentId: null,
		index: 0,
		label: 'Starting look',
		detail: edit.colors.length + ' colors',
		edit,
	}
	return { graph, steps: new Map([[id, first]]), preferred: new Map() }
}

export function currentStep(history: EditHistory): EditStep {
	return history.steps.get(history.graph.document.headNodeId)!
}

export function recordEdit(
	history: EditHistory,
	edit: Edit,
	label: string,
	detail: string
): EditHistory {
	const parent = currentStep(history)
	if (sameEdit(edit, parent.edit)) return history
	const graph = applyOperation(history.graph, {
		type: 'tritonizer',
		params: renderParams(edit),
	})
	const id = graph.document.headNodeId
	const step = {
		id,
		index: history.steps.size,
		parentId: parent.id,
		edit,
		label,
		detail,
	}
	return {
		graph,
		steps: new Map(history.steps).set(id, step),
		preferred: new Map(history.preferred).set(parent.id, id),
	}
}

export function navigateHistory(
	history: EditHistory,
	target: NodeId | 'undo' | 'redo'
): EditHistory {
	if (target === 'undo' || target === 'redo') {
		const graph =
			target === 'undo' ? undo(history.graph) : redo(history.graph)
		return graph === history.graph ? history : { ...history, graph }
	}
	if (
		target === history.graph.document.headNodeId ||
		!history.steps.has(target)
	)
		return history
	const graph = checkout(history.graph, target)
	const preferred = new Map(history.preferred)
	for (const node of getNodePath(graph)) {
		if (node.parentId) preferred.set(node.parentId, node.id)
	}
	const redoStack: NodeId[] = []
	for (let id = preferred.get(target); id; id = preferred.get(id))
		redoStack.push(id)
	return { graph: { ...graph, redoStack }, steps: history.steps, preferred }
}

export interface HistoryRow {
	readonly step: EditStep
	readonly level: number
	readonly fork: boolean
	readonly guides: readonly number[]
	readonly hasChildren: boolean
}

// Only a fork adds indentation. Even a long series of edits stays in one column.
export function historyRows(steps: ReadonlyMap<NodeId, EditStep>) {
	const children = new Map<NodeId | null, EditStep[]>()
	for (const step of steps.values()) {
		const group = children.get(step.parentId) ?? []
		group.push(step)
		children.set(step.parentId, group)
	}
	const rows: HistoryRow[] = []
	let branches = 0
	const pending = (children.get(null) ?? []).map((step) => ({
		step,
		level: 0,
		fork: false,
		guides: [] as readonly number[],
	}))
	while (pending.length) {
		const item = pending.pop()!
		const group = children.get(item.step.id) ?? []
		rows.push({ ...item, hasChildren: !!group.length })
		if (!group.length) branches++
		const fork = group.length > 1
		for (let i = group.length - 1; i >= 0; i--) {
			pending.push({
				step: group[i]!,
				level: item.level + (fork ? 1 : 0),
				fork,
				guides:
					i < group.length - 1
						? [...item.guides, item.level]
						: item.guides,
			})
		}
	}
	return { rows, branches }
}
