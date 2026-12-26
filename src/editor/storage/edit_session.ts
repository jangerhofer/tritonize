import { Schema } from 'effect'
import type { EditHistory, EditStep } from '@/editor/domain/edit_history'
import { masksMatch } from '@/editor/domain/tone_mask'
import type { NodeId, PipelineNode } from '@/editor/types/domain'
import { decodeUnknownSync } from '@/editor/types/schema_tools'
import {
	EditorDocumentSchema,
	NodeIdSchema,
	PipelineNodeSchema,
	RGBSchema,
	ToneMaskSchema,
} from '@/editor/types/schemas'

// IndexedDB preserves Maps, including insertion order. The nodes index does
// not, so each step also carries its original position in the timeline.
const palette = Schema.Array(RGBSchema).pipe(
	Schema.minItems(2),
	Schema.maxItems(8)
)
const edit = Schema.Struct({
	colors: palette,
	basis: palette,
	sigmoidMidpoint: Schema.Number.pipe(Schema.between(0, 1)),
	sigmoidStrength: Schema.Number.pipe(Schema.between(0.05, 4)),
	mask: Schema.optionalWith(ToneMaskSchema, { exact: true }),
	limit: Schema.Int.pipe(Schema.between(2, 24)),
	depth: Schema.Int.pipe(Schema.between(2, 6)),
})
const storedStep = Schema.Struct({
	inheritedStrokes: Schema.optionalWith(Schema.Int.pipe(Schema.positive()), {
		exact: true,
	}),
	node: PipelineNodeSchema,
	step: Schema.Struct({
		id: NodeIdSchema,
		parentId: Schema.NullOr(NodeIdSchema),
		index: Schema.Int,
		edit,
		label: Schema.String,
		detail: Schema.String,
	}),
})
const header = Schema.Struct({
	schemaVersion: Schema.Literal(1),
	revision: Schema.String,
	name: Schema.NonEmptyString,
	sample: Schema.Boolean,
	mode: Schema.Literal('original', 'filtered'),
	historyOpen: Schema.Boolean,
	tab: Schema.Literal('Palette', 'Tone', 'Variants'),
	document: EditorDocumentSchema,
	count: Schema.Int.pipe(Schema.positive()),
	redoStack: Schema.Array(NodeIdSchema),
	preferred: Schema.ReadonlyMapFromSelf({
		key: NodeIdSchema,
		value: NodeIdSchema,
	}),
})

export interface PhotoFile {
	readonly bytes: ArrayBuffer
	readonly type: string
	readonly lastModified: number
}

export interface EditSession {
	readonly history: EditHistory
	readonly name: string
	// The bundled sample can be reopened by reference. A user file with
	// the same name is still a separate photo with its own original bytes.
	readonly file: PhotoFile | null
	readonly mode: 'original' | 'filtered'
	readonly historyOpen: boolean
	readonly tab: 'Palette' | 'Tone' | 'Variants'
}

export function sessionCursor(session: EditSession, revision: string) {
	const { history, mode, historyOpen, tab } = session
	return {
		revision,
		mode,
		historyOpen,
		tab,
		document: history.graph.document,
		count: history.steps.size,
		redoStack: history.graph.redoStack,
		preferred: history.preferred,
	}
}

export function sessionHeader(session: EditSession, revision: string) {
	return {
		schemaVersion: 1 as const,
		name: session.name,
		sample: session.file === null,
		...sessionCursor(session, revision),
	}
}

// In memory, immutable stroke lists share the parent's paths. Store only the
// suffix on disk too, so a 100-stroke edit doesn't save 5,050 strokes.
export function sessionRecord(history: EditHistory, step: EditStep) {
	const node = history.graph.nodes.get(step.id)!
	const parent = step.parentId && history.steps.get(step.parentId)?.edit.mask
	const mask = step.edit.mask
	if (
		!mask ||
		!parent ||
		!parent.strokes.length ||
		node.op.type !== 'tritonizer' ||
		parent.strokes.length > mask.strokes.length ||
		!parent.strokes.every((stroke, i) => stroke === mask.strokes[i])
	)
		return { step, node }
	const inheritedStrokes = parent.strokes.length
	const suffix = { ...mask, strokes: mask.strokes.slice(inheritedStrokes) }
	return {
		inheritedStrokes,
		step: { ...step, edit: { ...step.edit, mask: suffix } },
		node: {
			...node,
			op: { ...node.op, params: { ...node.op.params, mask: suffix } },
		},
	}
}

export function restoreSession(
	raw: unknown,
	records: readonly unknown[],
	asset: { sourceId: string; file: PhotoFile } | undefined
): EditSession {
	const meta = decodeUnknownSync(header, raw)
	const {
		document,
		count,
		redoStack,
		preferred,
		name,
		mode,
		tab,
		historyOpen,
	} = meta
	if (
		!meta.sample &&
		(asset?.sourceId !== document.sourceAssetId ||
			!(asset.file?.bytes instanceof ArrayBuffer) ||
			!asset.file.bytes.byteLength ||
			typeof asset.file.type !== 'string' ||
			!Number.isFinite(asset.file.lastModified))
	)
		throw new Error('Missing original photo')
	if (records.length !== count) throw new Error('Incomplete edit history')
	const nodes = new Map<NodeId, PipelineNode>()
	const steps = new Map<NodeId, EditStep>()
	const ordered = records.map((record) =>
		decodeUnknownSync(storedStep, record)
	)
	ordered.sort((a, b) => a.step.index - b.step.index)
	for (const { node, step, inheritedStrokes } of ordered) {
		// Parents must already exist. This also rules out cycles before any
		// graph traversal, including cycles in the preferred redo path.
		if (
			!step.id ||
			step.id !== node.id ||
			step.parentId !== node.parentId ||
			steps.has(step.id) ||
			step.index !== steps.size ||
			step.edit.colors.length !== step.edit.basis.length ||
			(step.parentId === null
				? step.index !== 0 || step.id !== document.rootNodeId
				: !steps.has(step.parentId))
		)
			throw new Error('Invalid history step')
		if (inheritedStrokes) {
			const prev = step.parentId && steps.get(step.parentId)?.edit.mask
			if (
				!prev ||
				prev.strokes.length !== inheritedStrokes ||
				!step.edit.mask ||
				node.op.type !== 'tritonizer' ||
				!masksMatch(step.edit.mask, node.op.params.mask)
			)
				throw new Error('Invalid brush history')
			const added = step.edit.mask.strokes
			const mask = {
				...step.edit.mask,
				strokes: added.length
					? [...prev.strokes, ...added]
					: prev.strokes,
			}
			nodes.set(node.id, {
				...node,
				op: { ...node.op, params: { ...node.op.params, mask } },
			})
			steps.set(step.id, { ...step, edit: { ...step.edit, mask } })
		} else {
			nodes.set(node.id, node)
			steps.set(step.id, step)
		}
	}
	let head = document.headNodeId
	if (!steps.has(head)) throw new Error('Missing selected edit')
	for (const id of redoStack) {
		if (steps.get(id)?.parentId !== head)
			throw new Error('Invalid redo path')
		head = id
	}
	for (const [parent, child] of preferred)
		if (steps.get(child)?.parentId !== parent)
			throw new Error('Invalid branch')
	return {
		history: { graph: { document, nodes, redoStack }, steps, preferred },
		name,
		file: meta.sample ? null : asset!.file,
		mode,
		historyOpen,
		tab,
	}
}
