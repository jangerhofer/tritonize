import { chromium, webkit } from 'playwright'
import { pathToFileURL } from 'node:url'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const folder = process.argv[2] || 'standalone'
const url = pathToFileURL(folder + '/index.html').href
const b = process.env.QA_BROWSER === 'webkit'
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome', headless: true })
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
  const checkPreviews = async () => {
    const previews = await p.locator('.variant canvas').evaluateAll((canvases) =>
      canvases.map((canvas) => {
        const rect = canvas.getBoundingClientRect()
        const strip = canvas.closest('.strip').getBoundingClientRect()
        return {
          width: rect.width,
          height: rect.height,
          visible: getComputedStyle(canvas).visibility === 'visible' &&
            rect.left >= strip.left && rect.right <= strip.right &&
            rect.top >= strip.top && rect.bottom <= strip.bottom,
        }
      })
    )
    assert.equal(previews.length, 6)
    for (const { width, height, visible } of previews)
      assert(visible && width >= 50 && height >= 30,
        'Collapsed or clipped variant at ' + JSON.stringify(p.viewportSize()) + ': ' +
        JSON.stringify(previews))
  }
  await p.goto(url)
  await ready()
  await loaded()
  assert.equal(await p.locator('.filename').textContent(), 'Lenna.png')
  assert.deepEqual(await p.locator('.art img').evaluate((image) => [image.naturalWidth, image.naturalHeight]), [512, 512])
  await checkPreviews()
  const samples = await p.locator('.variant canvas').evaluateAll((canvases) =>
    canvases.map((canvas) => {
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
      const colors = new Uint32Array(pixels.data.buffer)
      return Array.from(colors.filter((_, i) => i % 521 === 0))
    })
  )
  assert(samples.every((sample) => new Set(sample).size > 1), 'Blank variant')
  assert.equal(new Set(samples.map((sample) => sample.join())).size, 6)
  pass('Local standalone opens Lenna with six visible, distinct variant previews')
  const tip = p.locator('.effect-tip')
  const assertOriginal = async () => {
    await isPressed('Original')
    assert(await p.locator('.art img').isVisible())
    assert(await p.locator('.art canvas').isHidden())
    assert.equal(await p.locator('.variant[aria-pressed=true]').count(), 0)
  }
  await assertOriginal()
  await p.keyboard.down('Backslash')
  await isPressed('Filtered')
  await p.keyboard.up('Backslash')
  await assertOriginal()
  for (const [width, height] of [[320, 568], [390, 844], [568, 320], [844, 390], [1440, 900]]) {
    await p.setViewportSize({ width, height })
    await p.waitForFunction(() => {
      const hint = document.querySelector('.effect-tip').getBoundingClientRect()
      const image = document.querySelector('.art').getBoundingClientRect()
      const bounds = document.querySelector('.bounds')
      const tabs = document.querySelector('.mobile-tabs').getBoundingClientRect()
      // Wait for the stage ResizeObserver before comparing Original and Filtered.
      return image.width === Math.min(bounds.clientWidth, bounds.clientHeight) &&
        hint.width > 0 && hint.left >= 0 && hint.right <= innerWidth &&
        hint.bottom <= image.top && (!tabs.width || hint.right <= tabs.left || hint.bottom <= tabs.top)
    })
    await checkPreviews()
    if (width <= 800 || height <= 510) await isPressed('Variants')
  }
  const before = await p.locator('.art').boundingBox()
  await button('Apply effect').click()
  await isPressed('Filtered')
  assert.equal(await current(), 'Variant 1')
  assert(await p.locator('.art canvas').isVisible())
  assert.deepEqual(await p.locator('.art').boundingBox(), before)
  assert(await button('Undo').isDisabled())
  assert.equal(await tip.count(), 0)
  await p.reload()
  await loaded()
  await assertOriginal()
  assert.equal(await tip.count(), 0)
  await p.keyboard.press('ArrowLeft')
  assert.equal(await current(), 'Variant 6')
  await button('Original').click()
  await button('Variant 1').click()
  await isPressed('Filtered')
  pass('First visit explains the effect, comparison works both ways and reload starts on Original')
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
  assert.equal(bytes.readUInt32BE(20), 400)
  await button('Export').click()
  await p.locator('.export-dialog input[type=checkbox]').check()
  await button('Download variants').click()
  await p.waitForFunction(() => !document.querySelector('dialog').open)
  await p.waitForTimeout(300)
  assert.equal(downloads.length, 3)
  pass(
    '400×400 PNG export and two batch PNG downloads',
    downloads.map((x) => x.suggestedFilename())
  )
  await button('History').click()
  const steps = p.locator('.history-step')
  const step = (index) => p.locator('[data-step="' + index + '"]')
  const activeStep = () => p.locator('.history-step[aria-current=step]').getAttribute('data-step')
  const saving = p.getByRole('switch', { name: 'Save photo and history in this browser' })
  const saved = () => p.getByText('Photo and history saved', { exact: true }).waitFor()
  const sourceBytes = () => p.locator('.art img').evaluate(async (image) => {
    const blob = await (await fetch(image.src)).blob()
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = reject
      reader.readAsDataURL(blob)
    })
  })
  const previousCount = await steps.count()
  assert(previousCount > 2)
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
  assert.equal(await p.locator('.filename').textContent(), 'Lenna.png')
  assert.equal(await steps.count(), previousCount)
  // Keep the large JPEG test independent of the sample shipped with the editor.
  await p.locator('input[type=file]').evaluate(async (input) => {
    const canvas = new OffscreenCanvas(4000, 3000)
    const ctx = canvas.getContext('2d')
    const gradient = ctx.createLinearGradient(0, 0, 4000, 3000)
    gradient.addColorStop(0, '#111')
    gradient.addColorStop(1, '#eee')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, 4000, 3000)
    const blob = await canvas.convertToBlob({type: 'image/jpeg'})
    const transfer = new DataTransfer()
    transfer.items.add(new File([blob], 'gradient.jpg', {type: blob.type}))
    input.files = transfer.files
    input.dispatchEvent(new Event('change', {bubbles: true}))
  })
  await p.waitForFunction(() => document.querySelector('.filename')?.textContent === 'gradient.jpg')
  await ready()
  await assertOriginal()
  assert.equal(await steps.count(), 1)
  assert.equal(await button('Undo').isDisabled(), true)
  const jpeg = await sourceBytes()
  await button('Reverse colors').click()
  const reversed = await hex()
  await saved()
  await p.reload()
  await loaded()
  assert.equal(await p.locator('.filename').textContent(), 'gradient.jpg')
  assert((await sourceBytes()) === jpeg, 'Restored photo must retain its original JPEG bytes')
  assert.equal(await activeStep(), '1')
  assert.equal(await hex(), reversed)
  await isPressed('Filtered')
  await button('Undo').click()
  await button('Original').click()
  await p.reload()
  await loaded()
  await assertOriginal()
  assert.equal(await activeStep(), '0')
  assert.equal(await button('Redo').isEnabled(), true)
  pass('Reload keeps the original 12 MP JPEG, filename, adjustments, view and redo path')
  await button('Close history').click()
  const sample = [...fs.readFileSync('public/sampleImage.png')]
  await p.evaluate((bytes) => {
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array(bytes)], 'dropped.png', { type: 'image/png' }))
    document
      .querySelector('main')
      .dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
  }, sample)
  await p.waitForFunction(() => document.querySelector('.filename')?.textContent === 'dropped.png')
  await ready()
  await assertOriginal()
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
  assert.equal(await p.locator('.filename').textContent(), 'Lenna.png')
  assert.equal(await p.locator('.variant').count(), 2)
  await button('Reset adjustments').click()
  await p.waitForFunction(() => document.querySelectorAll('.variant').length === 6)
  pass('Empty launch, settings persistence, sample restore')
  await p.keyboard.press('h')
  assert.equal(await activeStep(), '1')
  await step(0).click()
  assert.equal(await p.locator('.variant').count(), 2)
  await button('Redo').click()
  assert.equal(await p.locator('.variant').count(), 6)
  await button('Lagoon').click()
  const midpoint = p.getByRole('slider', { name: 'Midpoint' })
  const track = await midpoint.boundingBox()
  await p.mouse.move(track.x + track.width * 0.46, track.y + track.height / 2)
  await p.mouse.down()
  await p.mouse.move(track.x + track.width * 0.58, track.y + track.height / 2, {steps: 10})
  await p.waitForTimeout(580)
  await p.mouse.move(track.x + track.width * 0.72, track.y + track.height / 2, {steps: 10})
  await p.mouse.up()
  const editedMidpoint = await midpoint.inputValue()
  assert.notEqual(editedMidpoint, '0.46')
  assert.equal(await steps.count(), 4, 'One paused slider drag is one history step')
  await button('Variant 4').click()
  const variantHex = await hex()
  await step(2).click()
  assert.equal(await midpoint.inputValue(), '0.46')
  await button('Iris').click()
  await button('Reverse colors').click()
  await button('Undo').click()
  await button('Marigold').click()
  assert.equal(await steps.count(), 8)
  assert.equal(await activeStep(), '7')
  assert.equal(await step(5).getAttribute('data-parent'), '2')
  assert.equal(await step(7).getAttribute('data-parent'), '5')
  assert.match(await p.locator('.history-top').innerText(), /3 branches/)
  await step(4).click()
  assert.equal(await hex(), variantHex)
  assert.equal(await midpoint.inputValue(), editedMidpoint)
  assert.equal(await current(), 'Variant 4')
  await step(2).click()
  await p.reload()
  await loaded()
  assert.equal(await activeStep(), '2')
  assert.equal(await steps.count(), 8)
  assert.match(await p.locator('.history-top').innerText(), /3 branches/)
  await p.keyboard.press('Meta+Shift+z')
  assert.equal(await activeStep(), '3')
  await button('Redo').click()
  assert.equal(await activeStep(), '4')
  assert.equal(await current(), 'Variant 4')
  assert.equal(await hex(), variantHex)
  assert.equal(await midpoint.inputValue(), editedMidpoint)
  await button('Go to latest edit').click()
  assert.equal(await activeStep(), '7')
  await step(7).press('ArrowUp')
  assert.equal(await activeStep(), '6')
  await p.keyboard.press('Escape')
  assert.equal(await steps.count(), 0)
  pass('History groups a paused drag and restores nested branches and the chosen redo path after reload')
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
    [801, 511],
    [1024, 768],
    [1060, 740],
    [1280, 720],
    [1440, 900],
    [1920, 1080],
    [2056, 1236],
  ]
  for (const [width, height] of widths) {
    await p.setViewportSize({ width, height })
    await p.waitForTimeout(60)
    const mobile = width <= 800 || height <= 510
    if (mobile) await button('Variants').click()
    await checkPreviews()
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
    await button('History').click()
    if (!mobile) await checkPreviews()
    await p.waitForFunction(() => {
      const list = document.querySelector('.history-list')
      const selected = list.querySelector('[aria-current=step]').getBoundingClientRect()
      const frame = list.getBoundingClientRect()
      const toggle = document.querySelector('.history-save input').getBoundingClientRect()
      return selected.height > 0 && frame.top <= selected.top + 1 &&
        frame.bottom >= selected.bottom - 1 && list.scrollWidth <= list.clientWidth &&
        frame.left >= -1 && frame.right <= innerWidth + 1 && toggle.width >= 32 &&
        toggle.top >= frame.bottom && toggle.right <= innerWidth && toggle.bottom <= innerHeight
    })
    await step(5).click()
    assert.equal(await activeStep(), '5')
    await button('Go to latest edit').click()
    assert.equal(await activeStep(), '7')
    await button('Close history').click()
    const overflow = await p
      .locator('.inspector')
      .evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight])
    if (overflow[0] > 0 || overflow[1] > 0)
      console.log('Inspector overflow', width, height, overflow)
  }
  if (!failed)
    pass(
      'History, six previews, variant settings and header fit across ' + widths.length + ' viewports'
    )
  await button('History').click()
  await saved()
  assert.equal(await saving.isChecked(), true)
  await saving.click()
  assert.equal(await steps.count(), 8, 'Turning off saving keeps the current tab intact')
  await p.reload()
  await loaded()
  await button('History').click()
  assert.equal(await saving.isChecked(), false)
  assert.equal(await steps.count(), 1)
  await button('Reverse colors').click()
  await saving.click()
  await saved()
  await p.reload()
  await loaded()
  assert.equal(await activeStep(), '1')
  pass('Turning off saving forgets the session, re-enabling it saves in-memory edits')
  // Simulate reloading during the slider debounce, with no change or pointerup.
  await setRange(midpoint, 0.63)
  await p.reload()
  await loaded()
  assert.equal(await activeStep(), '2')
  assert.equal(await midpoint.inputValue(), '0.63')
  pass('An immediate reload commits an unfinished slider gesture once')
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
