import {
	For,
	Index,
	batch,
	createMemo,
	Show,
	createEffect,
	createSignal,
	onCleanup,
	onMount,
	type Component,
} from 'solid-js'
import { createEditorGraphState, type EditorGraphState } from '@/editor/domain'
import {
	createEditHistory,
	currentStep,
	navigateHistory,
	palettesMatch,
	recordEdit,
	renderParams,
	sameEdit,
	withoutMask,
	type Edit,
	type EditHistory,
} from '@/editor/domain/edit_history'
import { createToneMask } from '@/editor/domain/tone_mask'
import { createAssetId, createNodeId } from '@/editor/domain/ids'
import { EditorRenderOrchestrator } from '@/editor/engine'
import {
	capabilityForFormat,
	detectExportCapabilities,
	type ExportCapabilities,
} from '@/editor/export'
import { decodeUnknownSync } from '@/editor/types/schema_tools'
import { ExportOptionsSchema } from '@/editor/types/schemas'
import type { NodeId, PipelineNode, RGB, ToneMask } from '@/editor/types/domain'
import type { EditSession, PhotoFile } from '@/editor/storage/edit_session'
import {
	photoKey,
	SessionConflict,
	SessionStore,
	type RecentPhoto,
} from '@/editor/storage/session_store'
import { Logo, Icon } from './design_icons'
import { HistoryDrawer, type SaveStatus } from './history_drawer'
import { RecentPhotos } from './recent_photos'
import {
	drawVariant,
	mapTones,
	sampleImage,
	toneIndex,
	type ToneSample,
} from './tone_preview'
import './editor_root.css'
import { Slider } from './slider'
import { MaskEditor, MaskToggle, MaskIcon } from './mask_editor'

const DEFAULT_EXPORT_CAPABILITIES: ExportCapabilities = {
	jpeg: false,
	png: true,
	webp: false,
	avif: false,
	tiff: false,
}

const MAX_COLORS = 8
const MAX_PERMUTATION_INPUT = 6
const PERMUTATION_CARD_LIMIT = 9
const MIN_PREVIEW_LIMIT = 2
const MAX_PREVIEW_LIMIT = 24
const SETTINGS_STORAGE_KEY = 'tritonize.design.settings.v1'
const DEFAULT_SIGMOID_MIDPOINT = 0.46
const DEFAULT_SIGMOID_STRENGTH = 1.15
const DEFAULT_EXPORT_QUALITY = 0.92
const FILE_INPUT_ACCEPT =
	'image/png,image/jpeg,image/webp,image/avif,image/tiff,image/x-tiff'
const IMAGE_TYPES = new Set([
	'image/png',
	'image/jpeg',
	'image/webp',
	'image/avif',
	'image/tiff',
	'image/x-tiff',
])
const IMAGE_EXTENSIONS = [
	'.png',
	'.jpg',
	'.jpeg',
	'.webp',
	'.avif',
	'.tif',
	'.tiff',
] as const

function isSupportedImageFile(file: File): boolean {
	if (IMAGE_TYPES.has(file.type.toLowerCase())) {
		return true
	}

	const filename = file.name.toLowerCase()
	return IMAGE_EXTENSIONS.some((extension) => filename.endsWith(extension))
}

const devicePixelRatio = (): number => {
	if (typeof window === 'undefined') {
		return 1
	}

	return Number.isFinite(window.devicePixelRatio)
		? Math.max(1, window.devicePixelRatio)
		: 1
}

type ExportFormat = 'jpeg' | 'png' | 'webp' | 'avif' | 'tiff'
type PreviewMode = 'filtered' | 'original'

interface PersistedSettings {
	readonly palette: readonly RGB[]
	readonly sigmoidMidpoint: number
	readonly sigmoidStrength: number
	readonly previewLimit: number
	readonly previewPermutationDepth: number
	readonly exportFormat: ExportFormat
	readonly exportQuality: number
	readonly exportLongEdge: number | null
	readonly exportAllPermutations: boolean
	readonly effectTipSeen: boolean
}

const initialPalette: readonly RGB[] = [
	[18, 25, 40],
	[255, 102, 71],
	[248, 235, 209],
]

const exportFormats: readonly ExportFormat[] = [
	'jpeg',
	'png',
	'webp',
	'avif',
	'tiff',
]

function clampNumber(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value))
}

function parseRgbTuple(value: unknown): RGB | null {
	if (!Array.isArray(value) || value.length !== 3) {
		return null
	}

	const red = value[0]
	const green = value[1]
	const blue = value[2]
	if (
		typeof red !== 'number' ||
		typeof green !== 'number' ||
		typeof blue !== 'number'
	) {
		return null
	}

	return [
		clampNumber(Math.round(red), 0, 255),
		clampNumber(Math.round(green), 0, 255),
		clampNumber(Math.round(blue), 0, 255),
	]
}

function normalizePalette(value: unknown): readonly RGB[] | null {
	if (!Array.isArray(value)) {
		return null
	}

	const next: RGB[] = []
	for (const entry of value) {
		const color = parseRgbTuple(entry)
		if (!color) {
			return null
		}
		next.push(color)
	}

	if (next.length < 2) {
		return null
	}

	return next.slice(0, MAX_COLORS)
}

function isExportFormat(value: unknown): value is ExportFormat {
	return (
		typeof value === 'string' &&
		exportFormats.includes(value as ExportFormat)
	)
}

function loadPersistedSettings(): PersistedSettings | null {
	if (typeof window === 'undefined') {
		return null
	}

	try {
		const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY)
		if (!raw) {
			return null
		}

		const parsed = JSON.parse(raw) as Record<string, unknown>
		const palette = normalizePalette(parsed['palette'])
		if (!palette) {
			return null
		}

		const midpoint =
			typeof parsed['sigmoidMidpoint'] === 'number'
				? clampNumber(parsed['sigmoidMidpoint'], 0, 1)
				: DEFAULT_SIGMOID_MIDPOINT
		const strength =
			typeof parsed['sigmoidStrength'] === 'number'
				? clampNumber(parsed['sigmoidStrength'], 0.05, 4)
				: DEFAULT_SIGMOID_STRENGTH
		const previewLimit =
			typeof parsed['previewLimit'] === 'number'
				? clampNumber(
						Math.round(parsed['previewLimit']),
						MIN_PREVIEW_LIMIT,
						MAX_PREVIEW_LIMIT
					)
				: PERMUTATION_CARD_LIMIT
		const previewPermutationDepth =
			typeof parsed['previewPermutationDepth'] === 'number'
				? clampNumber(
						Math.round(parsed['previewPermutationDepth']),
						2,
						MAX_PERMUTATION_INPUT
					)
				: MAX_PERMUTATION_INPUT
		const format = isExportFormat(parsed['exportFormat'])
			? parsed['exportFormat']
			: 'png'
		const quality =
			typeof parsed['exportQuality'] === 'number'
				? clampNumber(parsed['exportQuality'], 0.1, 1)
				: DEFAULT_EXPORT_QUALITY
		const exportLongEdge =
			typeof parsed['exportLongEdge'] === 'number' &&
			parsed['exportLongEdge'] >= 1
				? Math.round(parsed['exportLongEdge'])
				: null
		const exportAllPermutations = parsed['exportAllPermutations'] === true
		return {
			palette,
			sigmoidMidpoint: midpoint,
			sigmoidStrength: strength,
			previewLimit,
			previewPermutationDepth,
			exportFormat: format,
			exportQuality: quality,
			exportLongEdge,
			exportAllPermutations,
			effectTipSeen: parsed['effectTipSeen'] === true,
		}
	} catch {
		return null
	}
}

function persistSettings(settings: PersistedSettings): void {
	if (typeof window === 'undefined') {
		return
	}

	try {
		window.localStorage.setItem(
			SETTINGS_STORAGE_KEY,
			JSON.stringify(settings)
		)
	} catch {
		// Ignore storage failures (private mode, quota, or blocked storage).
	}
}

function hexToRgb(hexColor: string): RGB {
	const normalized = hexColor.replace('#', '')
	if (normalized.length !== 6) {
		return [255, 255, 255]
	}

	const r = Number.parseInt(normalized.slice(0, 2), 16)
	const g = Number.parseInt(normalized.slice(2, 4), 16)
	const b = Number.parseInt(normalized.slice(4, 6), 16)

	return [r, g, b]
}

function rgbToHex(color: RGB): string {
	return `#${color.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
}

function createTritonizerPath(
	state: EditorGraphState,
	edit: Edit,
	colors: readonly RGB[]
): readonly PipelineNode[] {
	const rootNode = state.nodes.get(state.document.rootNodeId)
	if (!rootNode) {
		return []
	}

	return [
		rootNode,
		{
			id: createNodeId(),
			parentId: rootNode.id,
			op: {
				type: 'tritonizer',
				params: renderParams(edit, colors),
			},
			createdAt: Date.now(),
		},
	]
}

function generatePermutations(
	values: readonly RGB[],
	limit: number
): readonly RGB[][] {
	if (values.length <= 1) {
		return [values.slice()]
	}

	const output: RGB[][] = []
	const used: boolean[] = new Array(values.length).fill(false)
	const active: RGB[] = []

	const backtrack = (): void => {
		if (output.length >= limit) {
			return
		}

		if (active.length === values.length) {
			output.push([...active])
			return
		}

		for (let index = 0; index < values.length; index += 1) {
			if (output.length >= limit) {
				return
			}

			if (used[index]) {
				continue
			}

			const color = values[index]
			if (!color) {
				continue
			}

			used[index] = true
			active.push(color)
			backtrack()
			active.pop()
			used[index] = false
		}
	}

	backtrack()
	return output
}

interface Source {
	id: ReturnType<typeof createAssetId>
	key: string
	preview: string | undefined
	graph: EditorGraphState
	url: string
	name: string
	file: PhotoFile | null
	width: number
	height: number
	sample: ToneSample
}

function photoPreview(image: HTMLImageElement) {
	// A small original is enough to recognize a photo regardless of the
	// current palette. Failure here should never block opening the original.
	try {
		const thumb = document.createElement('canvas')
		const scale = Math.min(
			1,
			132 / Math.max(image.naturalWidth, image.naturalHeight)
		)
		thumb.width = Math.max(1, Math.round(image.naturalWidth * scale))
		thumb.height = Math.max(1, Math.round(image.naturalHeight * scale))
		const context = thumb.getContext('2d')
		if (!context) return
		context.drawImage(image, 0, 0, thumb.width, thumb.height)
		return thumb.toDataURL('image/jpeg', 0.8)
	} catch {
		return
	}
}

const defaultEdit: Edit = {
	colors: initialPalette,
	basis: initialPalette,
	sigmoidMidpoint: DEFAULT_SIGMOID_MIDPOINT,
	sigmoidStrength: DEFAULT_SIGMOID_STRENGTH,
	depth: MAX_PERMUTATION_INPUT,
	limit: PERMUTATION_CARD_LIMIT,
}

const presets = [
	{ name: 'Signal', colors: initialPalette },
	{ name: 'Lagoon', colors: ['#0b2939', '#40c4b3', '#f3eccc'].map(hexToRgb) },
	{ name: 'Iris', colors: ['#251746', '#997af4', '#fae4da'].map(hexToRgb) },
	{
		name: 'Marigold',
		colors: ['#261a28', '#ffb329', '#fff5d3'].map(hexToRgb),
	},
	{
		name: 'Blueprint',
		colors: ['#142555', '#4380ff', '#f7f6e8'].map(hexToRgb),
	},
	{
		name: 'Graphite',
		colors: ['#111115', '#878891', '#f3f3f4'].map(hexToRgb),
	},
]

const toneLabel = (i: number, count: number) =>
	i === 0
		? 'Shadows'
		: i === count - 1
			? 'Highlights'
			: count === 3
				? 'Midtones'
				: 'Tone ' + (i + 1)

const Mosaic: Component<{ colors: readonly RGB[] }> = (props) => (
	<div class="mosaic" aria-hidden="true">
		<Index each={props.colors}>
			{(color) => <span style={{ background: rgbToHex(color()) }} />}
		</Index>
	</div>
)

const keepTwo = (value: number) => value.toFixed(2)
const percentage = (value: number) => Math.round(value * 100) + '%'

export const EditorRoot: Component = () => {
	const orchestrator = new EditorRenderOrchestrator()
	const saved = loadPersistedSettings()
	const [source, setSource] = createSignal<Source | null>(null)
	const [opening, setOpening] = createSignal(true)
	const [rememberPhoto, setRememberPhoto] = createSignal(true)
	const [saveStatus, setSaveStatus] = createSignal<SaveStatus>('saving')
	const [error, setError] = createSignal('')
	const [dropping, setDropping] = createSignal(false)
	const firstVisit = !saved?.effectTipSeen
	const [selectedTab, setSelectedTab] = createSignal<EditSession['tab']>(
		firstVisit ? 'Variants' : 'Palette'
	)
	const [showTip, setShowTip] = createSignal(firstVisit)
	const [edit, setEdit] = createSignal<Edit>(
		saved
			? {
					colors: saved.palette,
					basis: saved.palette,
					sigmoidMidpoint: saved.sigmoidMidpoint,
					sigmoidStrength: saved.sigmoidStrength,
					limit: saved.previewLimit,
					depth: saved.previewPermutationDepth,
				}
			: defaultEdit
	)
	const [timeline, setTimeline] = createSignal<EditHistory>()
	const [historyOpen, setHistoryOpen] = createSignal(false)
	const [recentOpen, setRecentOpen] = createSignal(false)
	const [editingMask, setEditingMask] = createSignal(false)
	const mask = createMemo(() => edit().mask)
	const maskOpen = () => editingMask() && !!mask()
	const [gesture, setGesture] = createSignal<{
		key: string
		label: string
		detail: string
	}>()
	const canUndo = () =>
		!!timeline() && (!!gesture() || !!currentStep(timeline()!).parentId)
	const canRedo = () => !gesture() && !!timeline()?.graph.redoStack.length
	const [mode, setMode] = createSignal<PreviewMode>('original')
	const [peek, setPeek] = createSignal(false)
	const limit = createMemo(() => edit().limit)
	const depth = createMemo(() => edit().depth)
	const [caps, setCaps] = createSignal<ExportCapabilities>(
		DEFAULT_EXPORT_CAPABILITIES
	)
	const [format, setFormat] = createSignal<ExportFormat>(
		saved?.exportFormat ?? 'png'
	)
	const [quality, setQuality] = createSignal(
		saved?.exportQuality ?? DEFAULT_EXPORT_QUALITY
	)
	const [longEdge, setLongEdge] = createSignal(saved?.exportLongEdge ?? null)
	const [all, setAll] = createSignal(saved?.exportAllPermutations ?? false)
	const [progress, setProgress] = createSignal('')
	const [viewport, setViewport] = createSignal({ width: 900, height: 600 })
	const [zoom, setZoom] = createSignal(1)
	const [offset, setOffset] = createSignal({ x: 0, y: 0 })
	const [dragFrom, setDragFrom] = createSignal(-1)
	const [dragTo, setDragTo] = createSignal(-1)
	const [scrollBounds, setScrollBounds] = createSignal({
		left: false,
		right: false,
	})
	const [drawing, setDrawing] = createSignal(false)
	const [variantMenu, setVariantMenu] = createSignal(false)
	const [fullView, setFullView] = createSignal(false)
	const colors = createMemo(() => edit().colors)
	const original = () =>
		peek() ? mode() === 'filtered' : mode() === 'original'
	const waitingForFilter = () => drawing() && !original()
	const tipVisible = () =>
		showTip() && !!source() && !peek() && !fullView() && !historyOpen()
	const busy = () => opening() || Boolean(progress())
	const basis = createMemo(() => edit().basis)
	const length = createMemo(() => colors().length)
	const depthUsed = () => Math.min(length(), depth(), MAX_PERMUTATION_INPUT)
	const variants = createMemo(() => {
		const base = basis()
		const n = depthUsed()
		const tail = base.slice(n)
		return generatePermutations(base.slice(0, n), limit()).map((row) => [
			...row,
			...tail,
		])
	})
	const activeIndex = createMemo(() =>
		mode() === 'original'
			? -1
			: variants().findIndex((row) => palettesMatch(row, colors()))
	)
	const activePreset = () =>
		presets.findIndex((preset) => palettesMatch(preset.colors, colors()))
	const scale = createMemo(() => {
		const s = source()
		if (!s) return 1
		return Math.min(
			viewport().width / s.width,
			viewport().height / s.height
		)
	})
	const fit = createMemo(() => {
		const s = source()
		return {
			w: Math.max(1, Math.round(scale() * (s?.width ?? 1))),
			h: Math.max(1, Math.round(scale() * (s?.height ?? 1))),
		}
	})
	const sliderDepthMax = () =>
		Math.min(colors().length, MAX_PERMUTATION_INPUT)
	let file!: HTMLInputElement
	let filteredButton!: HTMLButtonElement
	let canvas!: HTMLCanvasElement
	let art!: HTMLDivElement
	let maskButton!: HTMLButtonElement
	let stage!: HTMLDivElement
	let list!: HTMLDivElement
	let dialog!: HTMLDialogElement
	let settings!: HTMLDivElement
	let playing = true
	let store: SessionStore | undefined
	let saveVersion = 0
	let loadingPhoto = false
	let gestureTimer: number | undefined
	let previewFrame = 0
	let inFlight = false
	let pending: {
		source: Source
		edit: Edit
		width: number
		height: number
	} | null = null
	const thumbs: HTMLCanvasElement[] = []
	let variantFrame = 0
	let lastTone: {
		sample: ToneSample
		mask: ToneMask | undefined
		midpoint: number
		strength: number
		count: number
		map: ReturnType<typeof mapTones>
	} | null = null

	// Preview every input. Commit one snapshot at the end of the gesture.
	function finishGesture() {
		const pending = gesture()
		if (!pending) return
		window.clearTimeout(gestureTimer)
		batch(() => {
			const previous = timeline()
			if (previous)
				setTimeline(
					recordEdit(previous, edit(), pending.label, pending.detail)
				)
			setGesture(undefined)
		})
	}

	function applyEffect() {
		setMode('filtered')
		setShowTip(false)
	}

	function dismissTip() {
		setShowTip(false)
		filteredButton.focus({ preventScroll: true })
	}

	function update(next: Edit, label: string, detail: string, key = '') {
		batch(() => {
			// Choosing the current preset or first variant still applies it.
			applyEffect()
			if (sameEdit(next, edit())) return
			if (gesture()?.key !== key) finishGesture()
			setEdit(next)
			const previous = timeline()
			if (!previous) return
			if (!key) {
				setTimeline(recordEdit(previous, next, label, detail))
				return
			}
			window.clearTimeout(gestureTimer)
			if (sameEdit(next, currentStep(previous).edit)) {
				setGesture(undefined)
				return
			}
			setGesture({ key, label, detail })
			// A paused brush or gradient is one edit until pointerup.
			if (key === 'mask-drag') return
			// Some pickers and scripted inputs omit change. Never split a held slider.
			gestureTimer = window.setTimeout(() => {
				if (!document.querySelector('input[type="range"]:active'))
					finishGesture()
			}, 500)
		})
	}

	function changeMask(
		next: ToneMask,
		label: string,
		detail: string,
		key = ''
	) {
		update({ ...edit(), mask: next }, label, detail, key)
	}

	function toggleMask() {
		const current = mask()
		if (!current) return
		changeMask(
			{ ...current, enabled: !current.enabled },
			current.enabled ? 'Disabled mask' : 'Enabled mask',
			'Local adjustments'
		)
	}

	function openMask() {
		if (!source() || busy()) return
		batch(() => {
			finishGesture()
			if (!mask())
				changeMask(
					createToneMask(toneMidpoint(), source()!.height),
					'Added mask',
					'Feathered gradient'
				)
			else applyEffect()
			setSelectedTab('Tone')
			setEditingMask(true)
		})
	}

	function closeMask() {
		finishGesture()
		setEditingMask(false)
		maskButton.focus({ preventScroll: true })
		maskButton.scrollIntoView({ block: 'nearest' })
	}

	function cancelMaskDrag() {
		const previous = timeline()
		if (!previous || gesture()?.key !== 'mask-drag') return
		batch(() => {
			setEdit(currentStep(previous).edit)
			setGesture(undefined)
		})
	}

	function history(target: NodeId | 'undo' | 'redo') {
		batch(() => {
			finishGesture()
			const previous = timeline()
			if (!previous) return
			const next = navigateHistory(previous, target)
			if (next === previous && (target === 'undo' || target === 'redo'))
				return
			setTimeline(next)
			setEdit(currentStep(next).edit)
			if (!currentStep(next).edit.mask) setEditingMask(false)
			applyEffect()
		})
		list.children[activeIndex()]?.scrollIntoView({
			block: 'nearest',
			inline: 'nearest',
		})
	}

	function toggleHistory(open: boolean) {
		finishGesture()
		if (open) {
			if (!timeline()) return
			setFullView(false)
			setVariantMenu(false)
			setEditingMask(false)
		}
		setHistoryOpen(open)
		if (!open) {
			const triggers = document.querySelectorAll<HTMLButtonElement>(
				'[aria-controls="edit-history"]'
			)
			Array.from(triggers)
				.find((button) => button.offsetWidth)
				?.focus({ preventScroll: true })
		}
	}

	function changePalette(
		next: readonly RGB[],
		label: string,
		detail = next.length + ' colors',
		key = ''
	) {
		update({ ...edit(), colors: next, basis: next }, label, detail, key)
		list?.scrollTo({ left: 0 })
	}

	function colorChange(index: number, hex: string, continuous = true) {
		if (!/^#?[\da-f]{6}$/i.test(hex)) return
		const next = [...colors()]
		next[index] = hexToRgb(hex)
		changePalette(
			next,
			toneLabel(index, next.length) + ' color',
			rgbToHex(next[index]!).toUpperCase(),
			continuous ? 'color' + index : ''
		)
	}

	function moveColor(from: number, to: number) {
		if (from < 0 || to < 0 || to >= colors().length || from === to) return
		const next = [...colors()]
		const [value] = next.splice(from, 1)
		if (value) {
			next.splice(to, 0, value)
			changePalette(
				next,
				'Reordered colors',
				'Position ' + (from + 1) + ' → ' + (to + 1)
			)
		}
	}

	function addColor() {
		const next = [...colors()]
		if (next.length >= MAX_COLORS) return
		const last = next.at(-1)!
		const before = next.at(-2)!
		const average = (i: 0 | 1 | 2) => Math.round((last[i] + before[i]) / 2)
		next.splice(next.length - 1, 0, [average(0), average(1), average(2)])
		changePalette(next, 'Added color')
	}

	function reorderStart(e: PointerEvent, i: number) {
		if (e.button !== 0) return
		const el = e.currentTarget as HTMLElement
		el.setPointerCapture(e.pointerId)
		setDragFrom(i)
		setDragTo(i)
		el.onpointermove = (move) => {
			const row = document
				.elementFromPoint(move.clientX, move.clientY)
				?.closest('[data-tone]')
			if (row) setDragTo(Number(row.getAttribute('data-tone')))
		}
		const end = () => {
			el.onpointerup = el.onpointermove = el.onpointercancel = null
			setDragFrom(-1)
			setDragTo(-1)
		}
		el.onpointerup = () => {
			moveColor(dragFrom(), dragTo())
			end()
		}
		el.onpointercancel = end
	}

	function fitImage() {
		setZoom(1)
		setOffset({ x: 0, y: 0 })
	}
	const maxZoom = () => Math.max(5, 8 / Math.max(0.0001, scale()))
	// The fitted photo can be much narrower than its viewport. Let it move
	// from the first zoom step so the point under the cursor stays put.
	function panLimits(at: number) {
		return {
			x: Math.max(
				0,
				(fit().w * at - Math.min(fit().w, viewport().width)) / 2
			),
			y: Math.max(
				0,
				(fit().h * at - Math.min(fit().h, viewport().height)) / 2
			),
		}
	}
	function zoomBy(factor: number, anchor = { x: 0, y: 0 }) {
		const next = clampNumber(zoom() * factor, 0.5, maxZoom())
		const ratio = next / zoom()
		const limit = panLimits(next)
		batch(() => {
			setZoom(next)
			setOffset(({ x, y }) => ({
				x: clampNumber(
					anchor.x + (x - anchor.x) * ratio,
					-limit.x,
					limit.x
				),
				y: clampNumber(
					anchor.y + (y - anchor.y) * ratio,
					-limit.y,
					limit.y
				),
			}))
		})
	}

	let lastPointer: { x: number; y: number } | undefined
	function rememberPointer(e: PointerEvent) {
		if (maskOpen()) lastPointer = { x: e.clientX, y: e.clientY }
	}
	function wheelZoom(e: WheelEvent) {
		if (
			!maskOpen() ||
			fullView() ||
			busy() ||
			!e.deltaY ||
			e.buttons ||
			gesture()?.key === 'mask-drag'
		)
			return
		e.preventDefault()
		const rect = art.getBoundingClientRect()
		const pixels =
			e.deltaY *
			(e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewport().height : 1)
		// Wheel events may have integer coordinates even on high-DPI displays.
		const anchor =
			lastPointer &&
			Math.abs(e.clientX - lastPointer.x) < 1 &&
			Math.abs(e.clientY - lastPointer.y) < 1
				? lastPointer
				: { x: e.clientX, y: e.clientY }
		zoomBy(
			Math.exp(
				clampNumber(-pixels * (e.ctrlKey ? 0.01 : 0.003), -0.7, 0.7)
			),
			{
				x: anchor.x - rect.left - rect.width / 2 + offset().x,
				y: anchor.y - rect.top - rect.height / 2 + offset().y,
			}
		)
	}

	function pan(e: PointerEvent) {
		if (zoom() <= 1 || e.button !== 0) return
		const target = e.currentTarget as HTMLElement
		target.setPointerCapture(e.pointerId)
		const { x, y } = offset()
		const limit = panLimits(zoom())
		target.onpointermove = (move) => {
			const dx = move.clientX - e.clientX,
				dy = move.clientY - e.clientY
			const horizontal = Math.abs(dx) >= Math.abs(dy)
			setOffset({
				x: clampNumber(
					x + (move.shiftKey && !horizontal ? 0 : dx),
					-limit.x,
					limit.x
				),
				y: clampNumber(
					y + (move.shiftKey && horizontal ? 0 : dy),
					-limit.y,
					limit.y
				),
			})
		}
		target.onpointerup = target.onpointercancel = () => {
			target.onpointermove =
				target.onpointerup =
				target.onpointercancel =
					null
		}
	}

	async function load(
		input: File | null,
		name: string,
		restored?: EditSession,
		recentKey?: string
	) {
		if (busy() || !playing) return
		finishGesture()
		setOpening(true)
		setError('')
		const startup = !!restored
		let id = createAssetId()
		let url = ''
		try {
			// A File or slice can still refer to a path on disk. Read once
			// so moving the original cannot break this preview or a reload.
			let file = input
				? {
						bytes: await input.arrayBuffer(),
						type: input.type,
						lastModified: input.lastModified,
					}
				: (restored?.file ?? null)
			if (!restored && store) {
				// Opening the same bytes under another name continues the same
				// graph. A changed file gets its own original and history.
				const key =
					recentKey ?? (input ? await store.find(file) : undefined)
				if (key) {
					const current = source()
					if (current?.key === key) {
						if (input && name !== current.name)
							setSource({ ...current, name })
						return
					}
					restored = await store.reopen(key)
					file = restored.file
					name = input?.name ?? restored.name
				}
			}
			id = restored?.history.graph.document.sourceAssetId ?? id
			const blob = file
				? new File([file.bytes], name, file)
				: await sampleBlob()
			if (!playing) return
			url = URL.createObjectURL(blob)
			const image = new Image()
			image.src = url
			// Let both decoders finish before disposing a failed import.
			// Otherwise disposal can overtake the worker's load response.
			const [loaded, sampled] = await Promise.allSettled([
				orchestrator.loadAsset(id, blob),
				image.decode().then(() => sampleImage(image)),
			])
			if (loaded.status === 'rejected') throw loaded.reason
			if (sampled.status === 'rejected') throw sampled.reason
			const sample = sampled.value
			if (!playing) {
				URL.revokeObjectURL(url)
				return
			}
			const width = image.naturalWidth
			const height = image.naturalHeight
			const graph =
				restored?.history.graph ??
				createEditorGraphState({ assetId: id, width, height })
			if (
				width !== graph.document.width ||
				height !== graph.document.height
			)
				throw new Error('The saved image dimensions changed.')
			const previous = source()
			const history =
				restored?.history ??
				createEditHistory(graph, withoutMask(edit()))
			// Make the new photo current only after both decoders succeed.
			const key = photoKey({ history, file })
			const preview = photoPreview(image)
			loadingPhoto = true
			const remember = store?.enabled ?? rememberPhoto()
			if (store && remember && (!startup || store.needsPreview))
				await save(
					{
						name,
						file,
						history,
						mode: restored?.mode ?? 'original',
						historyOpen: restored?.historyOpen ?? historyOpen(),
						tab: restored?.tab ?? selectedTab(),
					},
					preview
				)
			else if (startup) setSaveStatus('saved')
			else if (!remember) setSaveStatus('off')
			if (input && !store && !error())
				setError(
					'This tab can’t save the photo and history. Export before reloading.'
				)
			if (!playing) {
				URL.revokeObjectURL(url)
				return
			}
			const resumeView =
				restored && (file !== null || history.steps.size > 1)
			batch(() => {
				window.clearTimeout(gestureTimer)
				setGesture(undefined)
				setEditingMask(false)
				setTimeline(history)
				setEdit(currentStep(history).edit)
				if (restored) {
					setHistoryOpen(restored.historyOpen)
					if (resumeView) {
						setSelectedTab(restored.tab)
						setShowTip(false)
					}
				}
				setRememberPhoto(remember)
				setMode(restored && resumeView ? restored.mode : 'original')
				setPeek(false)
				fitImage()
				setDrawing(true)
				setSource({
					id,
					key,
					preview,
					graph,
					url,
					name,
					width,
					height,
					sample,
					file,
				})
			})
			if (restored)
				list.children[activeIndex()]?.scrollIntoView({
					block: 'nearest',
					inline: 'nearest',
				})
			if (previous) {
				URL.revokeObjectURL(previous.url)
				void orchestrator.disposeAsset(previous.id)
			}
			// ?empty is a launch option. Reloads after an explicit open should
			// return to that photo, including in the standalone build.
			const address = new URL(location.href)
			if (address.searchParams.has('empty')) {
				address.searchParams.delete('empty')
				try {
					window.history.replaceState(
						window.history.state,
						'',
						address
					)
				} catch {
					// Some browsers restrict URL changes on file:// pages.
				}
			}
		} catch {
			if (url) {
				URL.revokeObjectURL(url)
				void orchestrator.disposeAsset(id)
			}
			setError(
				restored || recentKey
					? 'Could not reopen the saved photo. Choose a file or try the sample.'
					: 'This image could not be opened. Try a PNG, JPEG or WebP file.'
			)
		} finally {
			loadingPhoto = false
			setOpening(false)
		}
	}

	function openFile(file: File | undefined) {
		if (!file) return
		if (!isSupportedImageFile(file)) {
			setError('Choose a PNG, JPEG, WebP, AVIF or TIFF image.')
			return
		}
		void load(file, file.name)
	}

	async function sampleBlob() {
		const response = await fetch('/sampleImage.png')
		if (!response.ok) throw new Error('Sample unavailable')
		return response.blob()
	}

	async function start() {
		const empty = new URLSearchParams(location.search).has('empty')
		let restored: EditSession | null = null
		try {
			store = await SessionStore.open()
			if (!playing) return store.close()
			restored = await store.read(empty)
			if (!store.enabled) {
				setRememberPhoto(false)
				setSaveStatus('off')
			}
		} catch {
			if (store) {
				// Leave a damaged record untouched until the user explicitly
				// chooses a new photo. Never save the sample over it on startup.
				setOpening(false)
				setError(
					'Could not restore the saved session. Open a photo or try the sample to start again.'
				)
				return
			}
			setSaveStatus('unavailable')
		}
		setOpening(false)
		if (empty || !playing) return
		if (restored) await load(null, restored.name, restored)
		else await load(null, 'Lenna.png')
	}

	function schedulePreview() {
		if (!playing || inFlight || previewFrame || !pending) return
		previewFrame = requestAnimationFrame(async () => {
			previewFrame = 0
			const job = pending
			if (!job || !playing) return
			pending = null
			inFlight = true
			try {
				const result = await orchestrator.renderPreview({
					assetId: job.source.id,
					nodePath: createTritonizerPath(
						job.source.graph,
						job.edit,
						job.edit.colors
					),
					width: job.width,
					height: job.height,
					zoom: 1,
					panX: 0,
					panY: 0,
				})
				const bitmap = result.bitmap
				if (playing && source() === job.source) {
					if (canvas.width !== bitmap.width)
						canvas.width = bitmap.width
					if (canvas.height !== bitmap.height)
						canvas.height = bitmap.height
					canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
					setDrawing(false)
				}
				bitmap.close()
			} catch (err) {
				if (source() === job.source) {
					setError(
						err instanceof Error
							? err.message
							: 'Preview unavailable.'
					)
					setDrawing(false)
				}
			} finally {
				inFlight = false
				schedulePreview()
			}
		})
	}

	createEffect(() => {
		const src = source()
		if (!src) return
		const ratio = Math.min(
			1,
			scale() * devicePixelRatio() * Math.max(1, zoom())
		)
		pending = {
			source: src,
			edit: edit(),
			width: Math.max(1, Math.round(src.width * ratio)),
			height: Math.max(1, Math.round(src.height * ratio)),
		}
		schedulePreview()
	})

	const toneMidpoint = createMemo(() => edit().sigmoidMidpoint)
	const toneStrength = createMemo(() => edit().sigmoidStrength)
	createEffect(() => {
		const sample = source()?.sample
		const rows = variants()
		const midpoint = toneMidpoint()
		const strength = toneStrength()
		const selection = mask()
		const count = length()
		if (!sample) return
		if (variantFrame) cancelAnimationFrame(variantFrame)
		variantFrame = requestAnimationFrame(() => {
			variantFrame = 0
			if (
				!lastTone ||
				lastTone.sample !== sample ||
				lastTone.midpoint !== midpoint ||
				lastTone.strength !== strength ||
				lastTone.mask !== selection ||
				lastTone.count !== count
			) {
				lastTone = {
					sample,
					midpoint,
					strength,
					count,
					mask: selection,
					map: mapTones(sample, midpoint, strength, count, selection),
				}
			}
			const map = lastTone.map
			rows.forEach((row, i) => {
				const thumbnail = thumbs[i]
				if (thumbnail) drawVariant(thumbnail, map, row)
			})
			measureStrip()
		})
	})

	createEffect(() => {
		persistSettings({
			palette: colors(),
			sigmoidMidpoint: toneMidpoint(),
			sigmoidStrength: toneStrength(),
			previewLimit: limit(),
			previewPermutationDepth: depth(),
			effectTipSeen: !showTip() || !!source(),
			exportFormat: format(),
			exportQuality: quality(),
			exportLongEdge: longEdge(),
			exportAllPermutations: all(),
		})
	})

	function save(session: EditSession | null, preview?: string) {
		if (!store) return
		const version = ++saveVersion
		setSaveStatus('saving')
		const task = session
			? store.write(session, preview)
			: store.disable(source()!.key)
		return task.then(
			() => {
				if (version === saveVersion)
					setSaveStatus(session ? 'saved' : 'off')
			},
			(reason) => {
				if (version !== saveVersion) return
				if (reason instanceof SessionConflict) {
					store?.close()
					store = undefined
					setSaveStatus('conflict')
					setError(
						'Another tab changed the saved photo or history. Edits in this tab are no longer saved.'
					)
				} else {
					setSaveStatus('failed')
					setError(
						session
							? 'Could not save this photo. Export it before switching or reloading. You can free space in Recent photos.'
							: 'Could not remove the saved copy from this browser.'
					)
				}
			}
		)
	}

	createEffect(() => {
		const src = source()
		const history = timeline()
		if (!src || !history || !store || !rememberPhoto()) return
		// Track committed steps and view selections, never individual drag frames.
		const snapshot = {
			name: src.name,
			file: src.file,
			history,
			mode: mode(),
			historyOpen: historyOpen(),
			tab: selectedTab(),
		}
		if (!loadingPhoto) void save(snapshot, src.preview)
	})

	async function removePhoto(photo: RecentPhoto) {
		if (!store) throw new Error('Storage unavailable')
		await store.remove(photo)
		if (source()?.key === photo.key) {
			// Forget this copy without turning off saving for future imports.
			setRememberPhoto(false)
			setSaveStatus('off')
		}
	}

	function toggleSaving(enabled: boolean) {
		setRememberPhoto(enabled)
		if (!enabled) void save(null)
	}

	function measureStrip() {
		if (!list) return
		setScrollBounds({
			left: list.scrollLeft > 1,
			right: list.scrollLeft + list.clientWidth < list.scrollWidth - 2,
		})
	}

	function stepVariant(direction: -1 | 1) {
		const count = variants().length
		const index = activeIndex()
		const start = index < 0 && direction < 0 ? 0 : index
		chooseVariant((start + count + direction) % count)
	}

	function chooseVariant(index: number) {
		const next = variants()[index]
		if (!next) return
		const preset = presets.find(({ colors }) =>
			palettesMatch(colors, basis())
		)
		update(
			{ ...edit(), colors: next },
			'Variant ' + (index + 1),
			preset?.name ?? next.length + ' colors'
		)
		list.children[index]?.scrollIntoView({
			block: 'nearest',
			inline: 'nearest',
		})
	}

	function changeDepthOrLimit(isDepth: boolean, value: number) {
		const key = isDepth ? 'depth' : 'limit'
		update(
			{ ...edit(), basis: colors(), [key]: value },
			isDepth ? 'Permutation depth' : 'Preview limit',
			value + (isDepth ? ' colors' : ' variants'),
			key
		)
	}

	function resetAdjustments() {
		batch(() => {
			setEditingMask(false)
			update(defaultEdit, 'Reset adjustments', 'Signal · Default tone')
			fitImage()
		})
	}

	async function exportImage() {
		const src = source()
		if (!src || busy()) return
		const targets = all() ? variants() : [colors()]
		const current = edit()
		const extension = format()
		const edge = longEdge()
		if (!capabilityForFormat(caps(), extension)) {
			setError('This format is unavailable.')
			return
		}
		const options = decodeUnknownSync(ExportOptionsSchema, {
			format: extension,
			colorProfile: 'srgb',
			metadataPolicy: 'preserve-when-possible',
			...(extension === 'png' || extension === 'tiff'
				? {}
				: { quality: quality() }),
			...(edge ? { targetLongEdge: edge } : {}),
		})
		try {
			setError('')
			for (let i = 0; i < targets.length; i++) {
				setProgress(
					targets.length === 1
						? 'Exporting…'
						: 'Exporting ' + (i + 1) + ' / ' + targets.length
				)
				const result = await orchestrator.queueExport({
					assetId: src.id,
					nodePath: createTritonizerPath(
						src.graph,
						current,
						targets[i]!
					),
					exportOptions: options,
				})
				const url = URL.createObjectURL(result.blob)
				const anchor = document.createElement('a')
				anchor.href = url
				const suffix =
					targets.length > 1
						? '-' + String(i + 1).padStart(2, '0')
						: ''
				anchor.download =
					src.name.replace(/\.[^.]+$/, '') +
					'-tritonize' +
					suffix +
					'.' +
					(extension === 'jpeg' ? 'jpg' : extension)
				anchor.click()
				window.setTimeout(() => URL.revokeObjectURL(url), 15000)
			}
			dialog.close()
		} catch (err) {
			dialog.close()
			setError(err instanceof Error ? err.message : 'Export failed.')
		} finally {
			setProgress('')
		}
	}

	function keyDown(event: KeyboardEvent) {
		if (dialog.open || recentOpen() || opening()) return
		if (event.key === 'Escape') {
			if (variantMenu()) setVariantMenu(false)
			else if (fullView()) setFullView(false)
			else if (maskOpen()) closeMask()
			else if (historyOpen()) toggleHistory(false)
			else if (error()) setError('')
			else if (tipVisible()) dismissTip()
			return
		}
		if (
			(event.target instanceof HTMLInputElement &&
				!['color', 'range'].includes(event.target.type)) ||
			event.target instanceof HTMLSelectElement
		)
			return
		if (event.metaKey || event.ctrlKey) {
			if (event.key.toLowerCase() === 'z') {
				event.preventDefault()
				history(event.shiftKey ? 'redo' : 'undo')
			}
			if (event.key.toLowerCase() === 'o') {
				event.preventDefault()
				if (!busy()) file.click()
			}
			return
		}
		if (event.key.toLowerCase() === 'h' && !event.altKey && !event.repeat) {
			toggleHistory(!historyOpen() || fullView())
			if (historyOpen())
				document
					.querySelector<HTMLButtonElement>(
						'.history-step[aria-current="step"]'
					)
					?.focus({ preventScroll: true })
			return
		}
		if (event.target instanceof HTMLInputElement) return
		if (event.key.toLowerCase() === 'm' && !event.altKey && !event.repeat) {
			if (maskOpen()) closeMask()
			else if (source() && !busy()) {
				setHistoryOpen(false)
				setFullView(false)
				openMask()
			}
			return
		}
		if (
			event.code === 'Space' &&
			!(event.target instanceof HTMLButtonElement)
		) {
			event.preventDefault()
			setPeek(true)
		}
		if (event.key === '\\') {
			event.preventDefault()
			setPeek(true)
		}
		if (event.key === '+' || event.key === '=') zoomBy(1.25)
		if (event.key === '-') zoomBy(0.8)
		if (event.key === '0') fitImage()
		if (event.key.toLowerCase() === 'f') setFullView((v) => !v)
		if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
			if (
				(event.target as HTMLElement)?.closest('.grip, .history-drawer')
			)
				return
			event.preventDefault()
			stepVariant(event.key === 'ArrowRight' ? 1 : -1)
		}
	}

	onMount(() => {
		const updateSize = () => {
			const w = stage.clientWidth
			const h = stage.clientHeight
			const prev = viewport()
			if (w > 0 && h > 0 && (prev.width !== w || prev.height !== h)) {
				setViewport({ width: w, height: h })
				setOffset({ x: 0, y: 0 })
			}
			measureStrip()
		}
		const observer = new ResizeObserver(updateSize)
		observer.observe(stage)
		observer.observe(list)
		updateSize()
		const keyUp = (event: KeyboardEvent) => {
			if (event.code === 'Space' || event.key === '\\') setPeek(false)
		}
		const blur = () => setPeek(false)
		const checkpoint = () => {
			finishGesture()
			store?.checkpoint()
		}
		const hidden = () => {
			if (document.hidden) checkpoint()
		}
		const dismiss = (event: PointerEvent) => {
			if (!settings?.contains(event.target as Node)) setVariantMenu(false)
		}
		window.addEventListener('keydown', keyDown)
		window.addEventListener('keyup', keyUp)
		window.addEventListener('blur', blur)
		window.addEventListener('pagehide', checkpoint)
		document.addEventListener('visibilitychange', hidden)
		window.addEventListener('pointerdown', dismiss)
		stage.addEventListener('wheel', wheelZoom, { passive: false })
		stage.addEventListener('pointermove', rememberPointer)
		void detectExportCapabilities().then((value) => {
			setCaps(value)
			if (!capabilityForFormat(value, format())) setFormat('png')
		})
		void orchestrator.init().then(start)
		onCleanup(() => {
			playing = false
			window.clearTimeout(gestureTimer)
			cancelAnimationFrame(previewFrame)
			cancelAnimationFrame(variantFrame)
			observer.disconnect()
			window.removeEventListener('keydown', keyDown)
			window.removeEventListener('keyup', keyUp)
			window.removeEventListener('blur', blur)
			window.removeEventListener('pagehide', checkpoint)
			document.removeEventListener('visibilitychange', hidden)
			store?.close()
			window.removeEventListener('pointerdown', dismiss)
			stage.removeEventListener('wheel', wheelZoom)
			stage.removeEventListener('pointermove', rememberPointer)
			const src = source()
			if (src) URL.revokeObjectURL(src.url)
			orchestrator.dispose()
		})
	})

	const pictureScale = () => percentage(scale() * zoom())
	const scaledSource = () => {
		const src = source()
		if (!src) return ''
		const ratio = Math.min(
			1,
			(longEdge() || Infinity) / Math.max(src.width, src.height)
		)
		return (
			Math.max(1, Math.floor(src.width * ratio)) +
			' × ' +
			Math.max(1, Math.floor(src.height * ratio)) +
			' px'
		)
	}

	return (
		<main
			class="app"
			inert={opening()}
			classList={{ focus: fullView(), 'first-visit': firstVisit }}
			data-tab={historyOpen() ? 'History' : selectedTab()}
			onChange={(event) => {
				if (
					event.target instanceof HTMLInputElement &&
					['range', 'color'].includes(event.target.type)
				)
					finishGesture()
			}}
			onDragOver={(e) => {
				if (!e.dataTransfer?.types.includes('Files')) return
				e.preventDefault()
				if (!busy() && !recentOpen()) setDropping(true)
			}}
			onDragLeave={(e) => {
				if (!e.relatedTarget) setDropping(false)
			}}
			onDrop={(e) => {
				e.preventDefault()
				setDropping(false)
				if (!busy() && !recentOpen()) openFile(e.dataTransfer?.files[0])
			}}
		>
			<input
				ref={file}
				type="file"
				hidden
				accept={FILE_INPUT_ACCEPT}
				aria-label="Choose image"
				onChange={(e) => {
					openFile(e.currentTarget.files?.[0])
					e.currentTarget.value = ''
				}}
			/>
			<header class="top">
				<div class="file-group">
					<h1>
						<Logo />
						<span>Tritonize</span>
					</h1>
					<i class="separator" />
					<div class="open-group">
						<button
							class="open"
							title="Open an image (⌘O)"
							aria-label="Open image"
							disabled={busy()}
							onClick={() => file.click()}
						>
							<Icon name="open" size={18} />
							<span>Open</span>
						</button>
						<button
							class="recent-trigger"
							aria-label="Recent photos"
							title="Recent photos"
							aria-haspopup="dialog"
							disabled={
								busy() ||
								saveStatus() === 'unavailable' ||
								saveStatus() === 'conflict'
							}
							onClick={() => {
								finishGesture()
								setPeek(false)
								setRecentOpen(true)
							}}
						>
							<span>Recent</span>
							<Icon name="right" size={14} />
						</button>
					</div>
					<span class="filename" title={source()?.name}>
						{source()?.name}
					</span>
				</div>
				<div class="compare" role="group" aria-label="Compare image">
					<button
						aria-pressed={original()}
						onClick={() => setMode('original')}
						disabled={!source()}
					>
						Original
					</button>
					<button
						ref={filteredButton}
						aria-pressed={!original()}
						aria-describedby={
							tipVisible() ? 'effect-tip' : undefined
						}
						onClick={applyEffect}
						disabled={!source()}
					>
						Filtered
					</button>
					<Show when={tipVisible()}>
						<div class="effect-tip">
							<span id="effect-tip">
								<button
									onClick={() => {
										applyEffect()
										filteredButton.focus({
											preventScroll: true,
										})
									}}
								>
									Apply effect
								</button>
								<span> or choose a variant</span>
							</span>
							<button
								aria-label="Dismiss tip"
								onClick={dismissTip}
							>
								<Icon name="close" size={15} />
							</button>
						</div>
					</Show>
				</div>
				<div class="actions">
					<button
						class="history-toggle"
						aria-label="History"
						title="History (H)"
						aria-keyshortcuts="H"
						aria-controls="edit-history"
						aria-expanded={historyOpen() && !fullView()}
						disabled={!timeline()}
						onClick={() =>
							toggleHistory(!historyOpen() || fullView())
						}
					>
						<Icon name="history" size={18} />
						<span>History</span>
					</button>
					<button
						class="icon"
						aria-label="Undo"
						title="Undo (⌘Z)"
						disabled={!canUndo()}
						onClick={() => history('undo')}
					>
						<Icon name="undo" />
					</button>
					<button
						class="icon"
						aria-label="Redo"
						title="Redo (⇧⌘Z)"
						disabled={!canRedo()}
						onClick={() => history('redo')}
					>
						<Icon name="redo" />
					</button>
					<i class="separator" />
					<button
						class="primary"
						aria-label="Export"
						disabled={busy() || !source()}
						onClick={() => dialog.showModal()}
					>
						<Icon name="export" size={17} />
						<span>Export</span>
					</button>
				</div>
			</header>

			<Show when={historyOpen() && source() && timeline()}>
				{(state) => (
					<HistoryDrawer
						history={state()}
						sample={source()!.sample}
						remember={rememberPhoto()}
						saveStatus={saveStatus()}
						onRememberChange={toggleSaving}
						onSelect={history}
						onClose={() => toggleHistory(false)}
					/>
				)}
			</Show>

			<section class="workbench" aria-label="Image preview">
				<div
					class="stage"
					data-panning={zoom() > 1}
					onPointerDown={pan}
					onDblClick={() => (zoom() === 1 ? zoomBy(2) : fitImage())}
				>
					<div class="bounds" ref={stage}>
						<div
							ref={art}
							class="art"
							classList={{
								unseen: !source() || waitingForFilter(),
								'pixel-zoom':
									maskOpen() && scale() * zoom() >= 2,
							}}
							style={{
								width: fit().w + 'px',
								height: fit().h + 'px',
								transform:
									'translate(' +
									offset().x +
									'px,' +
									offset().y +
									'px) scale(' +
									zoom() +
									')',
							}}
						>
							<canvas
								ref={canvas}
								aria-label="Filtered preview"
								classList={{ unseen: original() }}
							/>
							<Show when={source()}>
								{(src) => (
									<img
										src={src().url}
										alt="Original"
										draggable={false}
										classList={{ unseen: !original() }}
									/>
								)}
							</Show>
						</div>
					</div>
					<Show when={!source() && !opening()}>
						<div class="empty">
							<Icon name="photo" size={36} />
							<h2>Drop a photo here</h2>
							<p>Images stay on your device.</p>
							<button
								class="primary"
								disabled={busy()}
								onClick={() => file.click()}
							>
								Choose a photo
							</button>
							<button
								class="plain"
								disabled={busy()}
								onClick={() => void load(null, 'Lenna.png')}
							>
								Try a sample
							</button>
						</div>
					</Show>
					<Show when={opening() || waitingForFilter()}>
						<div role="status" class="loading">
							Opening image…
						</div>
					</Show>
				</div>
				<div class="status">
					<div class="size">
						<Icon name="imageSize" size={15} />
						{source()
							? source()!.width + ' × ' + source()!.height + ' px'
							: 'No image'}
					</div>
					<div class="zoom-tools">
						<button
							class="icon"
							aria-label="Zoom out"
							disabled={zoom() <= 0.5 || !source()}
							onClick={() => zoomBy(0.8)}
						>
							<Icon name="remove" size={16} />
						</button>
						<button
							class="zoom"
							title="Fit image (0)"
							onClick={fitImage}
							disabled={!source()}
						>
							{pictureScale()}
						</button>
						<button
							class="icon"
							aria-label="Zoom in"
							disabled={zoom() >= maxZoom() || !source()}
							onClick={() => zoomBy(1.25)}
						>
							<Icon name="add" size={16} />
						</button>
						<i class="separator" />
						<button
							class="icon"
							title="Fit image (0)"
							aria-label="Fit image"
							disabled={!source()}
							onClick={fitImage}
						>
							<Icon name="zoomFit" size={15} />
						</button>
					</div>
					<div class="view-tools">
						<button
							class="peek"
							aria-label="Hold to compare"
							title={
								mode() === 'original'
									? 'Hold to see filtered (backslash)'
									: 'Hold to see original (backslash)'
							}
							onPointerDown={(e) => {
								e.currentTarget.setPointerCapture(e.pointerId)
								setPeek(true)
							}}
							onPointerCancel={() => setPeek(false)}
							onPointerUp={() => setPeek(false)}
							onKeyDown={(e) => {
								if (e.key === ' ' || e.key === 'Enter')
									setPeek(true)
							}}
							onKeyUp={() => setPeek(false)}
							onBlur={() => setPeek(false)}
						>
							<Icon name="eye" size={16} />
							<span>Hold to compare</span>
						</button>
						<button
							class="icon focus-button"
							title="Focus mode (F)"
							aria-label="Focus mode"
							aria-pressed={fullView()}
							onClick={() => setFullView((v) => !v)}
						>
							<Icon name="focus" />
						</button>
					</div>
				</div>
				<Show when={error()}>
					<div role="alert" class="error">
						{error()}
						<button
							class="icon"
							aria-label="Dismiss"
							onClick={() => setError('')}
						>
							<Icon name="close" />
						</button>
					</div>
				</Show>
			</section>

			<nav class="mobile-tabs" aria-label="Editing tools">
				<For each={['Palette', 'Tone', 'Variants'] as const}>
					{(tab) => (
						<button
							aria-pressed={
								!historyOpen() && tab === selectedTab()
							}
							onClick={() => {
								setHistoryOpen(false)
								setEditingMask(false)
								setSelectedTab(tab)
							}}
						>
							{tab}
						</button>
					)}
				</For>
				<button
					aria-pressed={historyOpen()}
					aria-expanded={historyOpen()}
					aria-controls="edit-history"
					disabled={!timeline()}
					onClick={() => toggleHistory(!historyOpen())}
				>
					History
				</button>
			</nav>

			<aside
				class="inspector"
				aria-label="Adjustments"
				classList={{ 'editing-mask': maskOpen() }}
			>
				<Show when={editingMask() && mask()}>
					{(current) => (
						<MaskEditor
							mask={current()}
							photo={source()!}
							offset={offset()}
							viewport={viewport()}
							art={art}
							width={fit().w}
							height={fit().h}
							zoom={zoom()}
							visible={!original() && !fullView() && !busy()}
							onFilter={applyEffect}
							onEdit={changeMask}
							onCommit={finishGesture}
							onCancel={cancelMaskDrag}
							onToggle={toggleMask}
							onDone={closeMask}
							onRemove={() => {
								update(
									withoutMask(edit()),
									'Removed mask',
									'Global tone only'
								)
								closeMask()
							}}
						/>
					)}
				</Show>
				<div class="palette-block">
					<div class="section-title">
						<h2>
							<span class="desktop-summary">Palette</span>
							<span class="mobile-summary">
								{colors().length} colors
							</span>
						</h2>
						<div class="inline">
							<button
								class="icon mobile-reset"
								aria-label="Reset adjustments"
								title="Reset adjustments"
								onClick={resetAdjustments}
							>
								<Icon name="reset" size={16} />
							</button>
							<button
								class="icon"
								title="Reverse colors"
								aria-label="Reverse colors"
								onClick={() =>
									changePalette(
										[...colors()].reverse(),
										'Reversed colors'
									)
								}
							>
								<Icon name="reverse" />
							</button>
							<button
								class="icon"
								title="Add color"
								aria-label="Add color"
								disabled={colors().length >= MAX_COLORS}
								onClick={addColor}
							>
								<Icon name="add" size={19} />
							</button>
						</div>
					</div>
					<div class="spectrum">
						<Index each={colors()}>
							{(color, i) => (
								<label
									title={
										'Edit ' + toneLabel(i, colors().length)
									}
									style={{ background: rgbToHex(color()) }}
								>
									<input
										type="color"
										aria-label={
											toneLabel(i, colors().length) +
											' color'
										}
										value={rgbToHex(color())}
										onInput={(e) =>
											colorChange(
												i,
												e.currentTarget.value
											)
										}
									/>
								</label>
							)}
						</Index>
					</div>
					<div class="tones">
						<Index each={colors()}>
							{(color, i) => (
								<div
									class="tone-row"
									data-tone={i}
									classList={{
										dragged: dragFrom() === i,
										target:
											dragFrom() !== i && dragTo() === i,
									}}
								>
									<button
										class="grip"
										aria-label={
											'Reorder ' +
											toneLabel(i, colors().length)
										}
										title="Drag to reorder, or use the up and down arrows"
										onPointerDown={(e) =>
											reorderStart(e, i)
										}
										onKeyDown={(e) => {
											if (
												e.key !== 'ArrowDown' &&
												e.key !== 'ArrowUp'
											)
												return
											e.preventDefault()
											const dest =
												i +
												(e.key === 'ArrowDown' ? 1 : -1)
											moveColor(i, dest)
											document
												.querySelector<HTMLButtonElement>(
													'[data-tone="' +
														dest +
														'"] .grip'
												)
												?.focus()
										}}
									>
										<svg
											aria-hidden="true"
											viewBox="0 0 14 18"
											width="14"
											height="18"
											fill="currentColor"
										>
											<circle cx="4.5" cy="4" r="1.25" />
											<circle cx="9.5" cy="4" r="1.25" />
											<circle cx="4.5" cy="9" r="1.25" />
											<circle cx="9.5" cy="9" r="1.25" />
											<circle cx="4.5" cy="14" r="1.25" />
											<circle cx="9.5" cy="14" r="1.25" />
										</svg>
									</button>
									<label
										class="tone-name"
										title="Choose color"
									>
										<span
											style={{
												background: rgbToHex(color()),
											}}
										/>
										<input
											type="color"
											aria-label={
												'Choose ' +
												toneLabel(i, colors().length)
											}
											value={rgbToHex(color())}
											onInput={(e) =>
												colorChange(
													i,
													e.currentTarget.value
												)
											}
										/>
										{toneLabel(i, colors().length)}
									</label>
									<input
										type="text"
										class="hex"
										aria-label={
											toneLabel(i, colors().length) +
											' hex'
										}
										maxlength="7"
										spellcheck={false}
										value={rgbToHex(color()).toUpperCase()}
										onFocus={(e) =>
											e.currentTarget.select()
										}
										onChange={(e) =>
											colorChange(
												i,
												e.currentTarget.value.trim(),
												false
											)
										}
										onBlur={(e) => {
											e.currentTarget.value =
												rgbToHex(color()).toUpperCase()
										}}
										onKeyDown={(e) => {
											if (e.key === 'Escape') {
												e.currentTarget.value =
													rgbToHex(
														color()
													).toUpperCase()
												e.currentTarget.blur()
											}
											if (e.key === 'Enter')
												e.currentTarget.blur()
										}}
									/>
									<button
										class="icon delete"
										disabled={colors().length <= 2}
										title="Remove color"
										aria-label={
											'Remove ' +
											toneLabel(i, colors().length)
										}
										onClick={() =>
											changePalette(
												colors().filter(
													(_, j) => i !== j
												),
												'Removed ' +
													toneLabel(
														i,
														colors().length
													).toLowerCase()
											)
										}
									>
										<Icon name="close" size={15} />
									</button>
								</div>
							)}
						</Index>
					</div>
					<div class="presets">
						<h3>Presets</h3>
						<div>
							<For each={presets}>
								{(preset, i) => (
									<button
										aria-label={preset.name}
										title={preset.name}
										aria-pressed={i() === activePreset()}
										onClick={() =>
											changePalette(
												preset.colors,
												preset.name,
												'Preset'
											)
										}
									>
										<Mosaic colors={preset.colors} />
									</button>
								)}
							</For>
						</div>
					</div>
				</div>
				<div class="tone-block">
					<div class="section-title">
						<h2>
							<span class="desktop-summary">Tone</span>
							<span class="mobile-summary">Luminance</span>
						</h2>
						<div class="inline">
							<Show when={mask()}>
								{(current) => (
									<MaskToggle
										enabled={current().enabled}
										onToggle={toggleMask}
									/>
								)}
							</Show>
							<button
								class="mask-open"
								ref={maskButton}
								disabled={!source() || busy()}
								aria-keyshortcuts="M"
								title="Edit a local adjustment mask (M)"
								onClick={openMask}
							>
								<MaskIcon name="gradient" />
								{mask() ? 'Edit mask' : 'Add mask'}
							</button>
							<button
								class="icon"
								aria-label="Reset tone"
								title="Reset tone"
								onClick={() =>
									update(
										{
											...edit(),
											sigmoidMidpoint:
												DEFAULT_SIGMOID_MIDPOINT,
											sigmoidStrength:
												DEFAULT_SIGMOID_STRENGTH,
										},
										'Reset tone',
										'Default midpoint and strength'
									)
								}
							>
								<Icon name="reset" size={16} />
							</button>
						</div>
					</div>
					<div
						class="histogram"
						title="Image luminance mapped to palette colors"
						role="img"
						aria-label="Image luminance by palette color"
					>
						<Index each={source()?.sample.histogram ?? []}>
							{(bin, i) => (
								<i
									style={{
										height: Math.max(1, bin() * 98) + '%',
										'--tone': rgbToHex(
											colors()[
												toneIndex(
													(i + 0.5) / 96,
													edit().sigmoidMidpoint,
													edit().sigmoidStrength,
													colors().length
												)
											]!
										),
									}}
								/>
							)}
						</Index>
					</div>
					<Slider
						label="Midpoint"
						min={0}
						max={1}
						step={0.01}
						value={edit().sigmoidMidpoint}
						format={keepTwo}
						onInput={(value) =>
							update(
								{ ...edit(), sigmoidMidpoint: value },
								'Midpoint',
								keepTwo(value),
								'midpoint'
							)
						}
					/>
					<Slider
						label="Strength"
						min={0.05}
						max={4}
						step={0.05}
						value={edit().sigmoidStrength}
						format={keepTwo}
						onInput={(value) =>
							update(
								{ ...edit(), sigmoidStrength: value },
								'Strength',
								keepTwo(value),
								'strength'
							)
						}
					/>
				</div>
				<div class="reset-block">
					<button class="reset" onClick={resetAdjustments}>
						<Icon name="reset" size={15} />
						Reset adjustments
					</button>
				</div>
			</aside>

			<section class="variants" aria-label="Variants">
				<div class="section-title">
					<h2>
						Variants <span>{variants().length}</span>
					</h2>
					<div class="inline">
						<div class="settings" ref={settings}>
							<button
								class="icon"
								aria-label="Variant settings"
								title="Variant settings"
								aria-expanded={variantMenu()}
								onClick={() => setVariantMenu((v) => !v)}
							>
								<Icon name="sliders" />
							</button>
							<Show when={variantMenu()}>
								<div class="popover">
									<h3>Variant settings</h3>
									<Slider
										label="Preview limit"
										min={MIN_PREVIEW_LIMIT}
										max={MAX_PREVIEW_LIMIT}
										step={1}
										value={limit()}
										onInput={(n) =>
											changeDepthOrLimit(false, n)
										}
									/>
									<Slider
										label="Permutation depth"
										min={2}
										max={sliderDepthMax()}
										step={1}
										value={depthUsed()}
										onInput={(n) =>
											changeDepthOrLimit(true, n)
										}
									/>
								</div>
							</Show>
						</div>
						<i class="separator" />
						<button
							class="icon"
							title="Previous variant"
							aria-label="Previous variant"
							disabled={!source()}
							onClick={() => stepVariant(-1)}
						>
							<Icon name="left" />
						</button>
						<button
							class="icon"
							title="Next variant"
							aria-label="Next variant"
							disabled={!source()}
							onClick={() => stepVariant(1)}
						>
							<Icon name="right" />
						</button>
					</div>
				</div>
				<div
					class="rail"
					classList={{
						left: scrollBounds().left,
						right: scrollBounds().right,
					}}
				>
					<div class="strip" ref={list} onScroll={measureStrip}>
						<Index each={variants()}>
							{(row, i) => (
								<button
									class="variant"
									title={
										'Variant ' +
										(i + 1) +
										'  ·  ' +
										row().map(rgbToHex).join('  ')
									}
									disabled={!source()}
									aria-label={'Variant ' + (i + 1)}
									aria-pressed={i === activeIndex()}
									onClick={() => chooseVariant(i)}
								>
									<canvas
										ref={(el) => {
											thumbs[i] = el
										}}
									/>
									<Mosaic colors={row()} />
									<Show when={i === activeIndex()}>
										<span class="selected">
											<Icon name="check" size={13} />
										</span>
									</Show>
								</button>
							)}
						</Index>
					</div>
				</div>
			</section>

			<Show when={dropping()}>
				<div class="drop" role="status">
					<Icon name="open" size={32} />
					Drop to open photo
				</div>
			</Show>

			<Show when={recentOpen() && store}>
				{(storage) => (
					<RecentPhotos
						read={() => storage().recent()}
						current={source()?.key}
						onClose={() => setRecentOpen(false)}
						onSelect={(photo) =>
							void load(null, photo.name, undefined, photo.key)
						}
						onRemove={removePhoto}
						onOpen={() => file.click()}
					/>
				)}
			</Show>
			<dialog
				ref={dialog}
				class="export-dialog"
				aria-label="Export image"
				onCancel={(e) => {
					if (progress()) e.preventDefault()
				}}
			>
				<form
					onSubmit={(e) => {
						e.preventDefault()
						void exportImage()
					}}
				>
					<div class="section-title">
						<h2>Export image</h2>
						<button
							type="button"
							class="icon"
							aria-label="Close export"
							disabled={Boolean(progress())}
							onClick={() => dialog.close()}
						>
							<Icon name="close" />
						</button>
					</div>
					<fieldset disabled={Boolean(progress())}>
						<label class="field">
							Format
							<select
								value={format()}
								onChange={(e) =>
									setFormat(
										e.currentTarget.value as ExportFormat
									)
								}
							>
								<For
									each={exportFormats.filter((f) =>
										capabilityForFormat(caps(), f)
									)}
								>
									{(f) => (
										<option
											value={f}
											selected={format() === f}
										>
											{f.toUpperCase()}
										</option>
									)}
								</For>
							</select>
						</label>
						<Show when={format() !== 'png' && format() !== 'tiff'}>
							<Slider
								label="Quality"
								value={quality()}
								min={0.1}
								max={1}
								step={0.01}
								format={percentage}
								onInput={setQuality}
							/>
						</Show>
						<label class="field">
							Long edge (px)
							<input
								type="number"
								min="1"
								step="1"
								placeholder="Original"
								value={longEdge() ?? ''}
								onInput={(e) =>
									setLongEdge(
										e.currentTarget.value
											? e.currentTarget.valueAsNumber
											: null
									)
								}
							/>
						</label>
						<label class="check">
							<input
								type="checkbox"
								checked={all()}
								onChange={(e) =>
									setAll(e.currentTarget.checked)
								}
							/>
							Export all {variants().length} variants
						</label>
						<p class="hint">
							{scaledSource()} ·{' '}
							{all()
								? variants().length + ' separate files'
								: 'Filtered image'}
						</p>
					</fieldset>
					<button
						type="submit"
						class="primary"
						disabled={Boolean(progress())}
					>
						<Icon name="download" />
						{progress() ||
							(all() ? 'Download variants' : 'Download image')}
					</button>
				</form>
			</dialog>
		</main>
	)
}
