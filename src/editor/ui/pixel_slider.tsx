import type { Component } from 'solid-js'

// A long photo can have thousands of possible widths. Give the first few dozen
// pixels more travel on the slider and leave the number field in source pixels.
export const PixelSlider: Component<{
	label: string
	max: number
	value: number
	onInput: (pixels: number) => void
	onCommit?: () => void
}> = (props) => {
	const span = () => Math.log((props.max + 4) / 5)
	const position = () =>
		span() ? Math.log((props.value + 4) / 5) / span() : 0
	const clamp = (v: number) => Math.min(props.max, Math.max(1, Math.round(v)))
	const apply = (v: number) => {
		if (Number.isFinite(v) && clamp(v) !== props.value)
			props.onInput(clamp(v))
	}
	const arrows = (event: KeyboardEvent) => {
		const d =
			event.key === 'ArrowUp' || event.key === 'ArrowRight'
				? 1
				: event.key === 'ArrowDown' || event.key === 'ArrowLeft'
					? -1
					: 0
		if (!d) return
		event.preventDefault()
		event.stopPropagation()
		apply(props.value + d * (event.shiftKey ? 10 : 1))
	}
	return (
		<div class="slider pixel-slider">
			<span>
				{props.label}
				<label class="pixel-number">
					<input
						type="number"
						min="1"
						max={props.max}
						step="1"
						inputmode="numeric"
						aria-label={props.label + ' in pixels'}
						value={props.value}
						onFocus={(e) => e.currentTarget.select()}
						onBlur={(e) => {
							const field = e.currentTarget
							apply(field.valueAsNumber)
							field.value = String(props.value)
							props.onCommit?.()
						}}
						onKeyDown={(e) => {
							if (e.key === 'Enter' || e.key === 'Escape') {
								e.preventDefault()
								e.stopPropagation()
								if (e.key === 'Escape')
									e.currentTarget.value = String(props.value)
								e.currentTarget.blur()
							} else if (
								e.key === 'ArrowUp' ||
								e.key === 'ArrowDown'
							)
								arrows(e)
						}}
					/>
					px
				</label>
			</span>
			<input
				type="range"
				aria-label={props.label}
				min="0"
				max="1000"
				step="1"
				aria-valuetext={props.value + ' px'}
				value={Math.round(1000 * position())}
				disabled={props.max <= 1}
				style={{ '--progress': 100 * position() + '%' }}
				onInput={(e) =>
					apply(
						5 *
							Math.exp(
								(span() * e.currentTarget.valueAsNumber) / 1000
							) -
							4
					)
				}
				onKeyDown={arrows}
				onKeyUp={() => props.onCommit?.()}
			/>
		</div>
	)
}
