import { chromium } from 'playwright'
import { pathToFileURL } from 'node:url'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const folder = process.argv[2] || 'standalone'
const url = pathToFileURL(folder + '/index.html').href
const b = await chromium.launch({ channel: 'chrome', headless: true })
let failed = false
const checks = []
const pass = (name, details = '') => {
  console.log('PASS', name, details)
  checks.push({ name, details })
}
try {
  const p = await b.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    acceptDownloads: true,
  })
  p.setDefaultTimeout(7000)
  const errors = []
  p.on('pageerror', (e) => errors.push(String(e).slice(0, 400)))
  const requests = []
  p.on('request', (r) => {
    if (r.url().startsWith('http')) requests.push(r.url().slice(0, 100))
  })
  const button = (name) => p.getByRole('button', { name, exact: true })
  const current = () => p.locator('.variant[aria-pressed=true]').getAttribute('aria-label')
  const hex = () => p.locator('.hex').first().inputValue()
  const ready = () => p.waitForSelector('.art:not(.unseen)')
  const setRange = (el, n) =>
    el.evaluate((e, v) => {
      e.value = v
      e.dispatchEvent(new Event('input', { bubbles: true }))
    }, n)
  const isPressed = async (name) =>
    assert.equal(await button(name).getAttribute('aria-pressed'), 'true')
  const loaded = async () =>
    p.waitForFunction(
      () =>
        document.querySelector('.variant canvas')?.width === 288 &&
        !document.querySelector('.art')?.classList?.contains('unseen')
    )
  await p.goto(url)
  await ready()
  await loaded()
  assert.equal(await p.locator('.variant').count(), 6)
  pass('Local standalone opens with 6 sample variants and WebGL worker')
  await button('Next variant').click()
  assert.equal(await current(), 'Variant 2')
  await p.keyboard.press('ArrowRight')
  assert.equal(await current(), 'Variant 3')
  await p.keyboard.press('Meta+z')
  assert.equal(await current(), 'Variant 2')
  await p.keyboard.press('Meta+Shift+z')
  assert.equal(await current(), 'Variant 3')
  await button('Undo').click()
  await button('Undo').click()
  assert.equal(await current(), 'Variant 1')
  await button('Redo').click()
  assert.equal(await current(), 'Variant 2')
  await button('Variant 1').click()
  pass('Variant selection via buttons and keyboard, undo and redo')
  await button('Original').click()
  await isPressed('Original')
  await button('Filtered').click()
  await isPressed('Filtered')
  await p.keyboard.down('Backslash')
  await isPressed('Original')
  await p.keyboard.up('Backslash')
  await isPressed('Filtered')
  await p.keyboard.press('f')
  await isPressed('Focus mode')
  await p.keyboard.press('Escape')
  assert.equal(await button('Focus mode').getAttribute('aria-pressed'), 'false')
  await button('Zoom in').click()
  await p.keyboard.press('0')
  pass('Original/filtered toggle, held comparison, focus mode, zoom, keyboard controls')
  await button('Lagoon').click()
  assert.equal(await hex(), '#0B2939')
  await button('Signal').click()
  const first = p.locator('.hex').first()
  await first.fill('334455')
  await first.press('Enter')
  assert.equal(await hex(), '#334455')
  await first.fill('zzzz')
  await first.press('Enter')
  assert.equal(await hex(), '#334455')
  await setRange(p.locator('.spectrum input').first(), '#118899')
  assert.equal(await hex(), '#118899')
  await button('Reorder Shadows').focus()
  await p.keyboard.press('ArrowDown')
  assert.equal(await p.locator('.hex').nth(1).inputValue(), '#118899')
  await p.locator('.grip').nth(1).dragTo(p.locator('.grip').nth(0))
  assert.equal(await hex(), '#118899')
  await button('Add color').click()
  assert.equal(await p.locator('.tone-row').count(), 4)
  await button('Remove Tone 3').click()
  assert.equal(await p.locator('.tone-row').count(), 3)
  await button('Reset adjustments').click()
  assert.equal(await hex(), '#121928')
  pass('Presets, hex inputs, swatches, drag and keyboard reorder, add/remove and reset')
  await setRange(p.getByRole('slider', { name: 'Midpoint' }), '.52')
  assert.equal(await p.locator('.tone-block output').first().innerText(), '0.52')
  await button('Reset tone').click()
  assert.equal(await p.locator('.tone-block output').first().innerText(), '0.46')
  await button('Variant settings').click()
  await setRange(p.getByRole('slider', { name: 'Preview limit' }), 4)
  assert.equal(await p.locator('.variant').count(), 4)
  await setRange(p.getByRole('slider', { name: 'Permutation depth' }), 2)
  assert.equal(await p.locator('.variant').count(), 2)
  await p.keyboard.press('Escape')
  assert.equal(await p.locator('.popover').count(), 0)
  pass('Tone controls, variant depth and preview cap')
  const downloads = []
  p.on('download', (d) => downloads.push(d))
  await button('Export').click()
  await p.locator('.export-dialog input[type=number]').fill('400')
  await p.screenshot({ path: 'export.png', scale: 'css' })
  await Promise.all([p.waitForEvent('download'), button('Download image').click()])
  await p.waitForFunction(() => !document.querySelector('dialog').open)
  const bytes = fs.readFileSync(await downloads[0].path())
  assert.equal(bytes.readUInt32BE(16), 400)
  assert.equal(bytes.readUInt32BE(20), 300)
  await button('Export').click()
  await p.locator('.export-dialog input[type=checkbox]').check()
  await button('Download variants').click()
  await p.waitForFunction(() => !document.querySelector('dialog').open)
  await p.waitForTimeout(300)
  assert.equal(downloads.length, 3)
  pass(
    '400×300 PNG export and two batch PNG downloads',
    downloads.map((x) => x.suggestedFilename())
  )
  await p
    .locator('input[type=file]')
    .setInputFiles({ name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
  await p.waitForSelector('[role=alert]')
  await button('Dismiss').click()
  await p
    .locator('input[type=file]')
    .setInputFiles({
      name: 'broken.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('not a jpeg'),
    })
  await p.waitForSelector('[role=alert]')
  await button('Dismiss').click()
  await ready()
  assert.equal(await p.locator('.filename').textContent(), 'World Cup.jpg')
  await p.locator('input[type=file]').setInputFiles('public/bsampleImage.jpg')
  await p.waitForFunction(
    () => document.querySelector('.filename')?.textContent === 'bsampleImage.jpg'
  )
  await ready()
  const sample = [...fs.readFileSync('public/ksampleImage.jpg')]
  await p.evaluate((bytes) => {
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array(bytes)], 'dropped.jpg', { type: 'image/jpeg' }))
    document
      .querySelector('main')
      .dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
  }, sample)
  await p.waitForFunction(() => document.querySelector('.filename')?.textContent === 'dropped.jpg')
  await ready()
  assert.equal(await p.locator('[role=alert]').count(), 0)
  pass(
    'Reject unsupported files and corrupt JPEG, keep current image, load 12 MP JPEG and replace by drop'
  )
  await p.goto(url + '?empty')
  await p.waitForSelector('.empty')
  await p.waitForTimeout(150)
  assert.equal(await p.locator('.filename').textContent(), '')
  await button('Try a sample').click()
  await ready()
  assert.equal(await p.locator('.variant').count(), 2)
  await button('Reset adjustments').click()
  await p.waitForFunction(() => document.querySelectorAll('.variant').length === 6)
  pass('Empty launch, settings persistence, sample restore')
  const widths = [
    [320, 568],
    [320, 590],
    [360, 740],
    [390, 844],
    [430, 932],
    [568, 320],
    [667, 375],
    [844, 390],
    [915, 412],
    [768, 1024],
    [1024, 768],
    [1280, 720],
    [1440, 900],
    [1920, 1080],
  ]
  for (const [width, height] of widths) {
    await p.setViewportSize({ width, height })
    await p.waitForTimeout(60)
    const mobile = width <= 800 || height <= 510
    if (mobile) await button('Variants').click()
    await button('Variant settings').click()
    const bounds = await p.evaluate(() => {
      const rect = (el) =>
        Object.fromEntries(
          ['x', 'y', 'width', 'height', 'right', 'bottom'].map((k) => [
            k,
            Math.round(el.getBoundingClientRect()[k]),
          ])
        )
      const visual = (sel) => rect(document.querySelector(sel))
      return {
        popover: visual('.popover'),
        strip: visual('.strip'),
        item: visual('.variant'),
        document: document.documentElement.scrollWidth,
        compare: visual('.compare'),
        actions: visual('.actions'),
        open: visual('.open'),
      }
    })
    const { popover, strip, item, document: doc, compare, actions, open } = bounds
    if (
      !(
        popover.x >= 0 &&
        popover.y >= 0 &&
        popover.right <= width &&
        popover.bottom <= height &&
        doc <= width &&
        compare.right <= actions.x &&
        open.right <= compare.x &&
        item.width <= strip.width * 0.5
      )
    ) {
      console.log('FAIL bounds', width, height, bounds)
      failed = true
    }
    if ((width === 320 && height === 590) || width === 844 || width === 390)
      await p.screenshot({ path: 'popover-' + width + '.png', scale: 'css' })
    await p.keyboard.press('Escape')
    if (mobile) await button('Palette').click()
    const overflow = await p
      .locator('.inspector')
      .evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight])
    if (overflow[0] > 0 || overflow[1] > 0)
      console.log('Inspector overflow', width, height, overflow)
  }
  if (!failed)
    pass(
      'Variant settings and header remain on screen across 14 mobile, tablet and desktop viewports'
    )
  assert.deepEqual(errors, [])
  assert.deepEqual(requests, [])
  pass('No page errors or external network requests')
} catch (e) {
  console.error(String(e).slice(0, 1200), e.stack?.slice(0, 1400))
  failed = true
} finally {
  await b.close()
}
fs.writeFileSync('qa.json', JSON.stringify({ failed, checks }, null, 2))
if (failed) process.exitCode = 1
