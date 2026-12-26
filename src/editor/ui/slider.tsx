import type { Component } from 'solid-js'

export const Slider: Component<{
	label: string
	min: number
	max: number
	step: number
	value: number
	format?: (v: number) => string
	onInput: (value: number) => void
}> = (props) => (
	<label class="slider">
		<span>
			{props.label}
			<output>
				{props.format ? props.format(props.value) : props.value}
			</output>
		</span>
		<input
			type="range"
			aria-label={props.label}
			min={props.min}
			max={props.max}
			step={props.step}
			value={props.value}
			disabled={props.min === props.max}
			style={{
				'--progress':
					(props.max === props.min
						? 100
						: (100 * (props.value - props.min)) /
							(props.max - props.min)) + '%',
			}}
			onInput={(e) => props.onInput(e.currentTarget.valueAsNumber)}
		/>
	</label>
)
