// Run against the offline build. A flat gray fixture makes every expected
// transition between the two Iris bands exact, including in the tiny previews.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { chromium, webkit } from 'playwright'

const browser =
	process.env.QA_BROWSER === 'webkit'
		? await webkit.launch()
		: await chromium.launch({
				channel: 'chrome',
				headless: true,
				args: process.env.QA_CPU ? ['--disable-webgl'] : [],
			})
const page = await browser.newPage({
	viewport: { width: 1440, height: 960 },
	hasTouch: true,
	acceptDownloads: true,
})
page.setDefaultTimeout(8000)
const failures = []
page.on('pageerror', (e) => failures.push(String(e)))
page.on('request', (req) => {
	if (/^https?:/.test(req.url())) failures.push(req.url())
})
const button = (name) => page.getByRole('button', { name, exact: true })
const click = (name) => button(name).click()
const slider = (name) => page.getByRole('slider', { name, exact: true })
const pixels = (name) =>
	page.getByRole('spinbutton', { name: name + ' in pixels' })
const setPixels = async (name, value) => {
	await pixels(name).fill(String(value))
	await pixels(name).press('Enter')
	assert.equal(await pixels(name).inputValue(), String(value))
}
const setRange = (name, value) =>
	slider(name).evaluate((el, v) => {
		el.value = v
		for (const type of ['input', 'change'])
			el.dispatchEvent(new Event(type, { bubbles: true }))
	}, value)
const layer = page.locator('.mask-layer')
const plain = 250,
	adjusted = 153
async function bands(
	samples,
	selector = 'canvas[aria-label="Filtered preview"]'
) {
	await page.waitForFunction(
		({ selector, samples }) => {
			const canvas = document.querySelector(selector)
			if (!canvas?.width || !canvas.height) return false
			const ctx = canvas.getContext('2d')
			return samples.every(
				([x, y, r]) =>
					ctx.getImageData(x * canvas.width, y * canvas.height, 1, 1)
						.data[0] === r
			)
		},
		{ selector, samples }
	)
}
const openFixture = async (name, width = 401, height = 535) => {
	await page.locator('input[type=file]').evaluate(
		async (input, { name, width, height }) => {
			const canvas = new OffscreenCanvas(width, height)
			const ctx = canvas.getContext('2d')
			ctx.fillStyle = '#808080'
			ctx.fillRect(0, 0, width, height)
			const dt = new DataTransfer()
			dt.items.add(
				new File([await canvas.convertToBlob()], name, {
					type: 'image/png',
				})
			)
			input.files = dt.files
			input.dispatchEvent(new Event('change', { bubbles: true }))
		},
		{ name, width, height }
	)
	await page.waitForFunction(
		(n) => document.querySelector('.filename').textContent === n,
		name
	)
}
async function point(x, y) {
	const b = await layer.boundingBox()
	return [b.x + b.width * x, b.y + b.height * y]
}
const draw = async (from, to, pause = false) => {
	await page.mouse.move(...(await point(...from)))
	await page.mouse.down()
	await page.mouse.move(...(await point(...to)), { steps: 8 })
	if (pause) await page.waitForTimeout(600)
	await page.mouse.up()
}
const saved = () =>
	page.getByText('Photo and history saved', { exact: true }).waitFor()
const steps = page.locator('.history-step')
const current = () =>
	page.locator('.history-step[aria-current=step]').getAttribute('data-step')
const initial = [
	[0.25, 0.12, adjusted],
	[0.7, 0.18, adjusted],
	[0.25, 0.84, plain],
]
const painted = [
	[0.25, 0.12, plain],
	[0.7, 0.18, adjusted],
	[0.25, 0.84, adjusted],
]
const unmasked = [
	[0.25, 0.12, plain],
	[0.7, 0.18, plain],
	[0.25, 0.84, plain],
]

async function exportSamples(file) {
	const bytes = fs.readFileSync(await file.path())
	assert.equal(bytes.readUInt32BE(16), 401)
	assert.equal(bytes.readUInt32BE(20), 535)
	return page.evaluate(async (str) => {
		const image = new Image()
		image.src = 'data:image/png;base64,' + str
		await image.decode()
		const ctx = new OffscreenCanvas(401, 535).getContext('2d')
		ctx.drawImage(image, 0, 0)
		const pixels = ctx.getImageData(0, 0, 401, 535).data
		const colors = new Set()
		let opaque = true
		for (let i = 0; i < pixels.length; i += 4) {
			colors.add(pixels[i] * 65536 + pixels[i + 1] * 256 + pixels[i + 2])
			if (pixels[i + 3] !== 255) opaque = false
		}
		return {
			opaque,
			colors: [...colors].sort(),
			bands: [
				[0.25, 0.12],
				[0.7, 0.18],
				[0.25, 0.84],
			].map(([x, y]) => ctx.getImageData(401 * x, 535 * y, 1, 1).data[0]),
		}
	}, bytes.toString('base64'))
}

try {
	await page.goto(
		pathToFileURL((process.argv[2] ?? 'standalone') + '/index.html').href
	)
	await page.waitForSelector('.art:not(.unseen)')
	await openFixture('flat.png')
	await click('Iris')
	await setRange('Midpoint', 0.23)
	await setRange('Strength', 1.2)
	await bands(unmasked)
	await click('Add mask')
	await layer.waitFor()
	await bands(initial)
	assert.equal(await pixels('Feather').inputValue(), '24')
	await click('Flip gradient')
	await bands([
		[0.3, 0.12, plain],
		[0.3, 0.84, adjusted],
	])
	await click('Reset gradient')
	await setPixels('Feather', 40)
	await slider('Feather').press('ArrowLeft')
	assert.equal(await pixels('Feather').inputValue(), '39')
	await button('No effect').press('ArrowDown')
	assert.equal(await pixels('Feather').inputValue(), '40')
	await button('Move gradient').press('Shift+ArrowDown')
	assert.equal(
		await page
			.locator('.variant[aria-pressed=true]')
			.getAttribute('aria-label'),
		'Variant 1'
	)
	await draw([0.22, 0.28], [0.74, 0.29])
	await bands([
		[0.12, 0.2, adjusted],
		[0.86, 0.2, plain],
	])
	const handles = async () => {
		const start = await button('Full effect').boundingBox()
		const end = await button('No effect').boundingBox()
		return { dx: Math.abs(start.x - end.x), dy: Math.abs(start.y - end.y) }
	}
	await page.mouse.move(...(await point(0.18, 0.14)))
	await page.mouse.down()
	await page.mouse.move(...(await point(0.35, 0.77)), { steps: 4 })
	assert((await handles()).dx > 25)
	await page.keyboard.down('Shift')
	assert((await handles()).dx < 0.1)
	await page.keyboard.up('Shift')
	assert((await handles()).dx > 25)
	await page.keyboard.down('Shift')
	await page.mouse.up()
	await page.keyboard.up('Shift')
	assert((await handles()).dx < 0.1)
	await page.keyboard.down('Shift')
	await draw([0.26, 0.23], [0.78, 0.31])
	await page.keyboard.up('Shift')
	assert((await handles()).dy < 0.1)
	const fixed = await button('Full effect').boundingBox()
	const end = await button('No effect').boundingBox()
	await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2)
	await page.mouse.down()
	await page.keyboard.down('Shift')
	await page.mouse.move(fixed.x + 42, fixed.y + 180, { steps: 4 })
	await page.mouse.up()
	await page.keyboard.up('Shift')
	assert((await handles()).dx < 0.1)
	const center = await button('Move gradient').boundingBox()
	await page.mouse.move(
		center.x + center.width / 2,
		center.y + center.height / 2
	)
	await page.keyboard.down('Shift')
	await page.mouse.down()
	await page.mouse.move(center.x + 80, center.y + 30)
	await page.mouse.up()
	await page.keyboard.up('Shift')
	assert(
		Math.abs(center.y - (await button('Move gradient').boundingBox()).y) <
			0.1
	)
	console.log(
		'PASS Shift snaps a new gradient, either endpoint and movement, including mid-drag changes'
	)
	await click('Reset gradient')
	await bands(initial)
	await click('Original')
	assert(await layer.isHidden())
	await click('Filtered')
	await layer.waitFor()
	await click('History')
	const count = await steps.count()
	await click('Close history')
	await click('Edit mask')
	console.log(
		'PASS Gradient orientation, feather, keyboard, flip, reset and comparison'
	)

	const overlay = page.getByRole('checkbox', { name: 'Show mask' })
	await overlay.check()
	await click('Brush')
	assert.equal(await pixels('Brush size').inputValue(), '10')
	await page.keyboard.press('BracketLeft')
	assert.equal(await pixels('Brush size').inputValue(), '9')
	await setPixels('Brush size', 64)
	await setRange('Softness', 30)
	await draw([0.15, 0.12], [0.4, 0.12], true)
	await bands([
		[0.25, 0.12, plain],
		[0.7, 0.18, adjusted],
	])
	await click('Add')
	await page.touchscreen.tap(...(await point(0.25, 0.84)))
	await bands(painted)
	await bands(painted, '.variant canvas')
	await click('Undo')
	await bands([[0.25, 0.84, plain]])
	await click('Redo')
	await bands(painted)
	await page.mouse.move(...(await point(0.25, 0.12)))
	await page.mouse.down()
	await bands([[0.25, 0.12, adjusted]])
	await page.keyboard.press('Escape')
	await page.mouse.up()
	await bands(painted)
	await click('Export')
	const [file] = await Promise.all([
		page.waitForEvent('download'),
		click('Download image'),
	])
	const values = await exportSamples(file)
	assert(values.opaque)
	assert.deepEqual(values.colors, [0x997af4, 0xfae4da].sort())
	assert.deepEqual(
		values.bands,
		painted.map((p) => p[2])
	)
	await click('Export')
	await page.getByRole('checkbox', { name: 'Export all 6 variants' }).check()
	const files = []
	await Promise.all([
		page.waitForEvent('download', {
			predicate: (download) => files.push(download) === 6,
		}),
		click('Download variants'),
	])
	const orders = [
		[250, 153],
		[153, 250],
		[250, 37],
		[37, 250],
		[153, 37],
		[37, 153],
	]
	files.sort((a, b) =>
		a.suggestedFilename().localeCompare(b.suggestedFilename())
	)
	for (const [i, variant] of files.entries()) {
		const { opaque, bands, colors } = await exportSamples(variant)
		const [top, changed] = orders[i]
		assert(opaque)
		assert.equal(colors.length, 2)
		assert.deepEqual(bands, [top, changed, changed])
	}
	console.log(
		'PASS All six download variants keep the mask and use the selected color ordering'
	)
	await click('History')
	assert.equal(await steps.count(), count + 2)
	await bands(painted, '.history-step[aria-current=step] canvas')
	await saved()
	await page.reload()
	await saved()
	assert.equal(await steps.count(), count + 2)
	await bands(painted)
	await click('Undo')
	await click('Close history')
	await click('Edit mask')
	await setRange('Exposure', 0)
	await bands(unmasked)
	await click('History')
	assert.match(await page.locator('.history-top').innerText(), /2 branches/)
	await page.locator('[data-step="' + (count + 1) + '"]').click()
	assert.equal(Number(await current()), count + 1)
	await bands(painted)
	await click('Close history')
	console.log(
		'PASS Protect, Add, pause, cancellation, overlay-free export, thumbnails, branches and reload'
	)

	await click('Disable mask')
	await bands(unmasked)
	await click('Enable mask')
	await bands(painted)
	await click('Edit mask')
	await click('Brush')
	await click('Clear strokes')
	await bands(initial)
	await click('Undo')
	await bands(painted)
	await click('Remove mask')
	await bands(unmasked)
	assert(await button('Add mask').isVisible())
	await click('Undo')
	await bands(painted)
	await click('Edit mask')
	const beforeZoom = await layer.boundingBox()
	const px = Math.round(beforeZoom.x + beforeZoom.width * 0.29)
	const py = Math.round(beforeZoom.y + beforeZoom.height * 0.37)
	await page.mouse.move(px, py)
	await page.mouse.wheel(0, -180)
	await page.waitForFunction(
		(width) =>
			document.querySelector('.mask-layer').getBoundingClientRect()
				.width >
			width * 1.1,
		beforeZoom.width
	)
	const afterZoom = await layer.boundingBox()
	for (const [position, origin, dimension] of [
		[px, 'x', 'width'],
		[py, 'y', 'height'],
	]) {
		const relative = (position - beforeZoom[origin]) / beforeZoom[dimension]
		assert(
			Math.abs(
				afterZoom[origin] + relative * afterZoom[dimension] - position
			) < 1.5,
			'Wheel zoom should keep the image point under the pointer'
		)
	}
	await click('Fit image')
	await click('Zoom in')
	await click('Pan image')
	await draw([0.55, 0.5], [0.55, 0.43])
	await click('Brush')
	await click('Protect')
	await draw([0.58, 0.18], [0.82, 0.18])
	await bands([[0.7, 0.18, plain]])
	await click('Fit image')
	await bands([[0.7, 0.18, plain]])
	await click('Undo')
	await bands(painted)
	console.log(
		'PASS Disabling, clearing, removal, undo, pan and zoom remain photo-relative'
	)

	for (const [width, height] of [
		[320, 568],
		[390, 844],
		[568, 320],
		[844, 390],
		[801, 511],
		[1280, 720],
	]) {
		await page.setViewportSize({ width, height })
		for (const tool of ['Brush', 'Gradient']) {
			await click(tool)
			await layer.waitFor()
			assert(
				await page
					.locator('.inspector')
					.evaluate(
						(el) =>
							el.clientWidth > 0 &&
							el.scrollWidth <= el.clientWidth
					)
			)
			assert(
				await layer.evaluate(
					(el) =>
						Math.abs(
							el.getBoundingClientRect().width -
								el.closest('.art').getBoundingClientRect().width
						) < 1
				)
			)
			if (width === 320 && tool === 'Gradient') {
				await setPixels('Feather', 1)
				for (const name of [
					'Full effect',
					'Move gradient',
					'No effect',
				]) {
					assert(
						await button(name).evaluate((el) => {
							const b = el.getBoundingClientRect()
							return el.contains(
								document.elementFromPoint(
									b.x + b.width / 2,
									b.y + b.height / 2
								)
							)
						}),
						name + ' handle must be reachable'
					)
				}
				const knob = await button('Full effect').boundingBox()
				const x = knob.x + knob.width / 2,
					y = knob.y + knob.height / 2
				await page.mouse.move(x, y)
				await page.mouse.down()
				await page.mouse.move(x, y - 20, { steps: 4 })
				await page.mouse.up()
				assert(Number(await pixels('Feather').inputValue()) > 5)
				await click('Reset gradient')
			}
			await button('Remove mask').scrollIntoViewIfNeeded()
			await button('Done').scrollIntoViewIfNeeded()
		}
	}
	await click('Done')
	// A renamed copy should resume the same edits. Use different image bytes here.
	await openFixture('second.png', 403, 535)
	assert(await button('Add mask').isVisible())
	assert(await button('Undo').isDisabled())
	await click('Filtered')
	await bands(unmasked)
	await page.keyboard.press('m')
	await bands(initial)
	await page.keyboard.press('Escape')
	assert(await button('Edit mask').isVisible())
	await click('Reset adjustments')
	assert(await button('Add mask').isVisible())
	await openFixture('precise.png', 2081, 1217)
	await click('Iris')
	await setRange('Midpoint', 0.23)
	await setRange('Strength', 1.2)
	await click('Add mask')
	await click('Brush')
	await page.getByRole('checkbox', { name: 'Brush only' }).check()
	await bands(unmasked)
	assert.equal(await button('Add').getAttribute('aria-pressed'), 'true')
	await setPixels('Brush size', 1)
	await overlay.check()
	for (let i = 0; i < 20 && (await button('Zoom in').isEnabled()); i++)
		await click('Zoom in')
	const view = await layer.boundingBox()
	assert(view.width >= 2081 * 7.98)
	const maskShape = async (expected) =>
		page.waitForFunction((expected) => {
			const canvas = document.querySelector('.mask-overlay')
			const { width, height } = canvas
			const rgba = canvas
				.getContext('2d')
				.getImageData(0, 0, width, height).data
			let left = width,
				right = -1,
				top = height,
				bottom = -1
			for (let i = 0; i < width * height; i++) {
				if (rgba[i * 4 + 3] < 128) continue
				left = Math.min(left, i % width)
				right = Math.max(right, i % width)
				top = Math.min(top, Math.floor(i / width))
				bottom = Math.max(bottom, Math.floor(i / width))
			}
			if (expected === 'empty') return right === -1
			if (expected === 'horizontal')
				return top === bottom && right - left > 12
			if (expected === 'vertical')
				return left === right && bottom - top > 10
			return right - left > 8 && bottom - top > 4
		}, expected)
	const [cx, cy] = await point(0.5, 0.5)
	await page.mouse.move(cx - 90, cy - 38)
	await page.mouse.down()
	await page.mouse.move(cx + 100, cy + 32, { steps: 4 })
	await maskShape('free')
	await page.keyboard.down('Shift')
	await maskShape('horizontal')
	await page.keyboard.up('Shift')
	await maskShape('free')
	await page.keyboard.down('Shift')
	await page.mouse.up()
	await page.keyboard.up('Shift')
	await maskShape('horizontal')
	await click('Undo')
	await maskShape('empty')
	await page.keyboard.down('Shift')
	await page.mouse.move(cx - 28, cy - 80)
	await page.mouse.down()
	await page.mouse.move(cx + 14, cy + 80, { steps: 4 })
	await page.mouse.up()
	await page.keyboard.up('Shift')
	await maskShape('vertical')
	await click('Undo')
	await maskShape('empty')
	console.log(
		'PASS Shift locks one-pixel strokes to either axis. Undo removes each in one step'
	)
	await page.mouse.click(...(await point(0.5, 0.5)))
	await bands([
		[0.5, 0.5, adjusted],
		[0.5 + 1 / 2081, 0.5, plain],
	])
	await click('History')
	await saved()
	await page.reload()
	await saved()
	await click('Close history')
	await click('Edit mask')
	assert.equal(await pixels('Brush size').inputValue(), '1')
	assert(await page.getByRole('checkbox', { name: 'Brush only' }).isChecked())
	await click('Export')
	await page
		.getByRole('checkbox', { name: 'Export all 6 variants' })
		.uncheck()
	const [single] = await Promise.all([
		page.waitForEvent('download'),
		click('Download image'),
	])
	const png = fs.readFileSync(await single.path())
	const marks = await page.evaluate(async (encoded) => {
		const image = new Image()
		image.src = 'data:image/png;base64,' + encoded
		await image.decode()
		const { width, height } = image
		const ctx = new OffscreenCanvas(width, height).getContext('2d')
		ctx.drawImage(image, 0, 0)
		const data = ctx.getImageData(0, 0, width, height).data
		const hits = []
		for (let i = 0; i < data.length && hits.length < 5; i += 4)
			if (data[i] === 153)
				hits.push([(i / 4) % width, Math.floor(i / 4 / width)])
		return hits
	}, png.toString('base64'))
	assert.deepEqual(marks, [[1040, 608]])
	console.log(
		'PASS One source pixel survives zoom, brush-only mode, history reload and full-size export'
	)
	assert.deepEqual(failures, [])
	console.log(
		'PASS Compact layouts, new photo isolation, keyboard shortcut, reset and offline operation'
	)
} finally {
	await browser.close()
}
