import type { Component } from 'solid-js'

const paths = {
	open: 'M3 17V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v1 M3 18l2.3-6.1a1.5 1.5 0 0 1 1.4-1h14.1a1 1 0 0 1 .94 1.35l-2.2 6.2a2.2 2.2 0 0 1-2.1 1.5H5a2 2 0 0 1-2-2Z',
	export: 'M12 15V3m-5 5 5-5 5 5M4 13v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5',
	left: 'M14.5 5.5 8 12l6.5 6.5',
	right: 'M9.5 5.5 16 12l-6.5 6.5',
	add: 'M5 12h14M12 5v14',
	remove: 'M5 12h14',
	close: 'M6 6l12 12M6 18 18 6',
	check: 'M4 12l5 5 11-11',
	undo: 'M8 4 3 9l5 5M3 9h11a6 6 0 0 1 0 12h-2',
	redo: 'M16 4l5 5-5 5M21 9H10a6 6 0 0 0 0 12h2',
	history: 'M3 4v5h5M3.4 9a9 9 0 1 1 .2 6.5M12 7v5l3.4 2',
	branch: 'M6 6v12M18 6v1a5 5 0 0 1-5 5h-2a5 5 0 0 0-5 5M4 4a2 2 0 1 0 4 0 2 2 0 1 0-4 0Zm12 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0ZM4 20a2 2 0 1 0 4 0 2 2 0 1 0-4 0Z',
	reset: 'M3 5v5h5M3.2 10A9 9 0 1 1 4 16',
	reverse: 'M4 8h16l-4-4m4 12H4l4 4',
	sliders:
		'M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm6 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
	zoomFit: 'M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5',
	photo: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 16l5-5 7 7M13 16l4-4 4 4M15.5 8h.01',
	eye: 'M2 12s3.3-7 10-7 10 7 10 7-3.3 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
	imageSize: 'M3 4h18v16H3V4Zm4 4h4m-4 0v4m10 4h-4m4 0v-4',
	download: 'M12 3v12m-5-5 5 5 5-5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
	focus: 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M8 12h8m-4-4v8',
} as const

type Glyph = keyof typeof paths
export const Icon: Component<{ name: Glyph; size?: number }> = (props) => (
	<svg
		width={props.size ?? 17}
		height={props.size ?? 17}
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="1.75"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d={paths[props.name]} />
	</svg>
)

export const Logo: Component = () => (
	<svg
		class="brand-mark"
		width="31"
		height="25"
		viewBox="0 0 31 25"
		fill="none"
		aria-hidden="true"
	>
		<path d="M7 2h6L6 23H0Z" fill="#ff694d" />
		<path d="M16 2h6l-7 21H9Z" fill="#f4efdf" />
		<path d="M25 2h6l-7 21h-6Z" fill="#808795" />
	</svg>
)
