// Run with node scripts/qa-recent.mjs <offline folder> [previous offline folder].
// Both versions run on an isolated local origin. No user images are needed.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, webkit } from 'playwright'

const build = path.join(process.argv[2] ?? 'standalone', 'index.html')
const older = process.argv[3] && path.join(process.argv[3], 'index.html')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recent-qa-'))
const file = path.join(dir, 'index.html')
const url = pathToFileURL(file).href
const browser =
	process.env.QA_BROWSER === 'webkit'
		? await webkit.launch()
		: await chromium.launch({ channel: 'chrome', headless: true })
const context = await browser.newContext({
	viewport: { width: 1440, height: 960 },
})
const page = await context.newPage()
page.setDefaultTimeout(8000)
const errors = []
page.on('pageerror', (error) => errors.push(String(error)))
context.on('request', (request) => {
	if (/^https?:/.test(request.url())) errors.push(request.url())
})
const button = (name, p = page) => p.getByRole('button', { name, exact: true })
const click = (name) => button(name).click()
const filename = page.locator('.filename')
const ready = () => page.waitForSelector('.art:not(.unseen)')
const opened = async (name) => {
	await page.waitForFunction(
		(n) => document.querySelector('.filename')?.textContent === n,
		name
	)
	await ready()
}
const open = async (name, buffer) => {
	const image = page.locator('img[alt="Original"]')
	const before = await image.getAttribute('src')
	const changed = (await filename.textContent()) === name
	await page
		.locator('input[type=file]')
		.setInputFiles({ name, mimeType: 'image/png', buffer })
	if (changed)
		await page.waitForFunction(
			(src) => document.querySelector('img[alt="Original"]')?.src !== src,
			before
		)
	await opened(name)
}
const saved = () =>
	page.getByText('Photo and history saved', { exact: true }).waitFor()
const steps = page.locator('.history-step')
const active = () =>
	page.locator('.history-step[aria-current=step]').getAttribute('data-step')
const dialog = page.locator('dialog.recent-dialog')
const rows = dialog.locator('.recent-select')
const row = (name) => rows.filter({ hasText: name })
async function recents() {
	await click('Recent photos')
	await dialog.waitFor()
	await dialog.locator('.recent-select,.recent-empty').first().waitFor()
}
async function select(name) {
	await row(name).click()
	await dialog.waitFor({ state: 'detached' })
	await opened(name)
}
async function confirmRemoval(name) {
	await click('Remove ' + name)
	await click('Remove photo')
	await dialog.locator('.recent-confirm').waitFor({ state: 'detached' })
	assert.equal(await row(name).count(), 0)
}
const screenshot = async (name) => {
	if (process.env.QA_SHOTS)
		await page.screenshot({
			path: path.join(process.env.QA_SHOTS, name + '.png'),
		})
}
const bytes = () =>
	page
		.locator('.art img')
		.evaluate(async (img) =>
			Array.from(
				new Uint8Array(await (await fetch(img.src)).arrayBuffer())
			)
		)

try {
	fs.copyFileSync(older || build, file)
	await page.goto(url)
	await opened('Lenna.png')
	const photos = await page.evaluate(async () => {
		const items = []
		for (const colors of [
			['#40216a', '#fe735c'],
			['#0a2367', '#41c7b0'],
			['#000', '#eee'],
		]) {
			const canvas = new OffscreenCanvas(301, 227)
			const ctx = canvas.getContext('2d')
			const gradient = ctx.createLinearGradient(0, 0, 170, 220)
			colors.forEach((color, i) => gradient.addColorStop(i, color))
			ctx.fillStyle = gradient
			ctx.fillRect(0, 0, 301, 227)
			items.push([
				...new Uint8Array(
					await (await canvas.convertToBlob()).arrayBuffer()
				),
			])
		}
		return items
	})
	const size = Math.max(...photos.map((a) => a.length))
	const [first, second, third] = photos.map((a) =>
		Buffer.concat([Buffer.from(a), Buffer.alloc(size - a.length)])
	)
	const original = 'mountain.png',
		renamed = 'mountain after moving to a different folder.png'
	await open(original, first)
	await click('Iris')
	await click('Add mask')
	await click('Brush')
	const b = await page.locator('.mask-layer').boundingBox()
	await page.mouse.click(b.x + b.width * 0.3, b.y + b.height * 0.2)
	await click('Done')
	await click('History')
	await saved()
	assert.equal(await active(), '3')
	await click('Undo')
	await click('Reverse colors')
	assert.equal(await active(), '4')
	await click('Undo')
	await saved()
	assert.match(await page.locator('.history-top').innerText(), /2 branches/)
	if (older) {
		fs.copyFileSync(build, file)
		await page.reload()
		await opened(original)
		await saved()
		assert.deepEqual(await bytes(), [...first])
		assert.equal(await active(), '2')
		assert.equal(await steps.count(), 5)
		console.log(
			'PASS Upgrade keeps the previous original, mask and both edit branches'
		)
	}
	await open(original, second)
	await saved()
	assert.deepEqual(await bytes(), [...second])
	assert.equal(await steps.count(), 1)
	assert(await button('Undo').isDisabled())
	assert(await button('Add mask').isVisible())
	await click('Lagoon')
	await saved()
	await recents()
	assert.equal(await row(original).count(), 2)
	await rows.filter({ hasText: '4 edits' }).click()
	await page.waitForFunction(
		() => document.querySelectorAll('.history-step').length === 5
	)
	await saved()
	assert.deepEqual(await bytes(), [...first])
	assert.equal(await active(), '2')
	await click('Redo')
	assert.equal(await active(), '4')
	await steps.nth(3).click()
	await saved()
	assert(await button('Edit mask').isVisible())
	await page.reload()
	await opened(original)
	await saved()
	assert.equal(await active(), '3')
	assert.equal(await steps.count(), 5)
	console.log(
		'PASS Changed bytes at the same name, dimensions and size get an independent timeline. Switching and reload restore the selected branch and redo path'
	)
	await open('meadow.png', third)
	await click('Reverse colors')
	await saved()
	await open(renamed, first)
	await saved()
	assert.equal(await active(), '3')
	assert.equal(await steps.count(), 5)
	await open('snow.png', first)
	await saved()
	await recents()
	assert.equal(await row(renamed).count(), 0)
	assert.equal(await row('snow.png').count(), 1)
	assert.equal(await row(original).count(), 1)
	await select(original)
	await saved()
	assert.deepEqual(await bytes(), [...second])
	assert.equal(await active(), '1')
	await recents()
	await select('snow.png')
	await saved()
	assert.equal(await active(), '3')
	await recents()
	await page.waitForFunction(() =>
		[...document.querySelectorAll('.recent-preview img')].every(
			(img) => img.naturalWidth > 0
		)
	)
	assert.equal(
		await dialog.locator('.recent-select img').count(),
		await rows.count()
	)
	console.log(
		'PASS A renamed file resumes its history both from a different photo and from the same open photo'
	)

	await screenshot('recent')
	for (const [width, height] of [
		[320, 568],
		[375, 650],
		[390, 800],
		[704, 348],
		[801, 511],
		[810, 680],
		[875, 680],
		[876, 680],
		[1101, 780],
		[1366, 792],
	]) {
		await page.setViewportSize({ width, height })
		await page.evaluate(
			() =>
				new Promise((r) =>
					requestAnimationFrame(() => requestAnimationFrame(r))
				)
		)
		assert(
			await page.evaluate(() => {
				const box = (s) =>
					document.querySelector(s).getBoundingClientRect()
				const d = box('.recent-dialog')
				return (
					box('.recent-trigger').right <=
						box('.compare').left + 0.5 &&
					box('.compare').right <= box('.actions').left + 0.5 &&
					d.width <= innerWidth &&
					d.height <= innerHeight &&
					box('.recent-open').bottom <= d.bottom &&
					[
						...document.querySelectorAll(
							'.recent-dialog,.recent-dialog ul,.recent-dialog li'
						),
					].every((el) => el.scrollWidth <= el.clientWidth)
				)
			}),
			'No overlaps at ' + width + 'x' + height
		)
		if (width === 320) await screenshot('recent-320')
	}
	await click('Remove ' + original)
	await screenshot('remove')
	await page.keyboard.press('Escape')
	assert.equal(await row(original).count(), 1)
	await confirmRemoval(original)
	await click('Close recent photos')
	await page.reload()
	await opened('snow.png')
	await recents()
	assert.equal(await row(original).count(), 0)
	await confirmRemoval('snow.png')
	await page.keyboard.press('Escape')
	await dialog.waitFor({ state: 'detached' })
	assert.equal(await active(), '3')
	assert.equal(
		await page
			.getByRole('switch', {
				name: 'Save photo and history in this browser',
			})
			.isChecked(),
		false
	)
	await click('Reverse colors')
	await page.reload()
	await opened('Lenna.png')
	await recents()
	assert.equal(await row('snow.png').count(), 0)
	await select('meadow.png')
	await saved()
	assert.equal(await active(), '1')
	assert.deepEqual(await bytes(), [...third])
	console.log(
		'PASS Recent photos fits desktop and phone widths. Removing a saved photo leaves the other histories untouched, including when the removed photo is open'
	)
	await open('reopened.png', first)
	await saved()
	assert.equal(await steps.count(), 1)
	await page
		.locator('input[type=file]')
		.setInputFiles({
			name: 'bad.png',
			mimeType: 'image/png',
			buffer: Buffer.from('broken'),
		})
	await page.waitForSelector('[role=alert]')
	await page.reload()
	await opened('reopened.png')
	await recents()
	await select('meadow.png')
	await saved()
	assert.equal(await active(), '1')
	assert.deepEqual(errors, [])
	console.log(
		'PASS Removed photos start fresh on reimport. A broken file leaves existing photos intact. No external requests'
	)

	// A quota failure must abort all writes, including the active pointer.
	await page.evaluate(() => {
		const put = IDBObjectStore.prototype.put
		IDBObjectStore.prototype.put = function (...args) {
			if (this.name === 'assets') {
				throw new DOMException(
					'Simulated storage limit',
					'QuotaExceededError'
				)
			}
			return put.apply(this, args)
		}
	})
	await open('out-of-space.png', second)
	await page.getByText('Storage update failed', { exact: true }).waitFor()
	await page.reload()
	await opened('meadow.png')
	await saved()
	assert.deepEqual(await bytes(), [...third])
	await recents()
	assert.equal(await row('out-of-space.png').count(), 0)
	await click('Close recent photos')
	console.log(
		'PASS Failed saves cannot evict a photo or replace the active pointer'
	)

	const other = await context.newPage()
	other.setDefaultTimeout(7000)
	other.on('pageerror', (e) => errors.push(String(e)))
	await other.goto(url)
	const otherSaved = () =>
		other.getByText('Photo and history saved', { exact: true }).waitFor()
	await otherSaved()
	await recents()
	await select('reopened.png')
	await click('Iris')
	await saved()
	await button('Reverse colors', other).click()
	await otherSaved()
	await recents()
	assert.equal(
		await row('meadow.png').filter({ hasText: '2 edits' }).count(),
		1
	)
	await click('Remove meadow.png')
	await button('Reverse colors', other).click()
	await otherSaved()
	await click('Remove photo')
	await dialog.getByRole('alert').waitFor()
	assert.equal(
		await row('meadow.png').filter({ hasText: '3 edits' }).count(),
		1
	)
	await select('meadow.png')
	await saved()
	await button('Reverse colors', other).click()
	await other
		.getByText('Newer session in another tab', { exact: true })
		.waitFor()
	await other.close()
	await page.reload()
	await opened('meadow.png')
	await saved()
	assert.equal(await active(), '3')
	console.log(
		'PASS Two tabs can work on different photos. A stale remove or stale edit cannot overwrite newer changes'
	)

	const saving = page.getByRole('switch', {
		name: 'Save photo and history in this browser',
	})
	await saving.click()
	await page.reload()
	await opened('Lenna.png')
	await recents()
	assert.equal(await row('meadow.png').count(), 0)
	await select('reopened.png')
	assert.equal(await active(), '1')
	assert.equal(await saving.isChecked(), false)
	await saving.click()
	await saved()
	await page.reload()
	await opened('reopened.png')
	await saved()
	assert.equal(await active(), '1')
	assert.deepEqual(errors, [])
	console.log(
		'PASS Turning off saving forgets only the open photo and respects the setting across tabs and reloads'
	)

	for (let i = 0; i < 6; i++) {
		await open(
			'trail-' + i + '.png',
			Buffer.concat([first, Buffer.alloc(i + 1)])
		)
		await saved()
	}
	await recents()
	const search = dialog.getByRole('searchbox')
	await search.fill('missing')
	await dialog.getByText('No matching photos.').waitFor()
	await search.fill('TRAIL-3')
	assert.equal(await rows.count(), 1)
	await select('trail-3.png')
	await saved()
	await recents()
	assert.equal(
		await rows.first().locator('strong').textContent(),
		'trail-3.png'
	)
	assert.equal(await row('Lenna.png').count(), 1)
	assert.equal(await rows.count(), 8)
	await page.keyboard.press('Escape')
	assert.deepEqual(errors, [])
	console.log('PASS Search finds older photos without truncating the library')
} catch (e) {
	console.error(e, errors)
	await screenshot('recent-error')
	throw e
} finally {
	await browser.close()
	fs.rmSync(dir, { recursive: true, force: true })
}
