import fs from 'node:fs'
import path from 'node:path'
const folder = process.argv[2] ?? 'standalone'
fs.mkdirSync(folder, { recursive: true })
const dir = 'dist/assets'
const files = fs.readdirSync(dir)
const entry = files.find((file) => /^index-.*\.js$/.test(file))
const cssFile = files.find((file) => /^index-.*\.css$/.test(file))
const workerFile = files.find((file) => /^entry-.*\.js$/.test(file))
const css = fs.readFileSync(path.join(dir, cssFile), 'utf8')
const sample = fs.readFileSync('public/ksampleImage.jpg').toString('base64')
const worker = fs.readFileSync(path.join(dir, workerFile), 'utf8')
const raw = fs.readFileSync(path.join(dir, entry), 'utf8')
const workerURL = 'new URL("/assets/' + workerFile + '",import.meta.url)'
if (!raw.includes(workerURL) || !raw.includes('"/ksampleImage.jpg"'))
  throw new Error('Cannot resolve the sample and worker in this bundle')
const js = raw
  .replace('{type:"module"}', '{type:"classic"}')
  .replace(
    workerURL,
    () => 'URL.createObjectURL(new Blob([' + JSON.stringify(worker) + '],{type:"text/javascript"}))'
  )
  .replace('"/ksampleImage.jpg"', () => '"data:image/jpeg;base64,' + sample + '"')
  .replaceAll(/<\/script/gi, '<\\/script')
const html =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Tritonize</title><style>' +
  css +
  '</style></head><body><div id="root"></div><script type="module">' +
  js +
  '</script></body></html>'
fs.writeFileSync(path.join(folder, 'index.html'), html)
