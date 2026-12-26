import { chromium } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'
const b = await chromium.launch(), p = await b.newPage({ viewport: { width: 1540, height: 1400 } })
const sheet = async (name, files, w, h) => {
  await p.setContent(`<body style="margin:0;display:flex;flex-wrap:wrap;gap:8px;background:#444;font:12px sans-serif;color:#fff">${files.map((f) => `<div style="width:${w}px"><div>${f.split('/').pop()}</div><div style="height:${h}px;overflow:hidden"><img style="width:${w}px" src="data:image/png;base64,${readFileSync(f).toString('base64')}"></div></div>`).join('')}`)
  await p.evaluate(() => Promise.all([...document.images].map((i) => i.decode())))
  const full = await p.locator('body').screenshot({ type: 'jpeg', quality: 60 })
  console.log(`SHEET ${name}`); console.log(full.toString('base64').match(/.{1,4000}/g).join('\n')); console.log('ENDSHEET')
}
const list = (d, w) => readdirSync(`test-results/${d}`).filter((f) => f.endsWith(`-${w}.png`)).map((f) => `test-results/${d}/${f}`)
const cut = (l, n) => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, i * n + n))
for (const [i, l] of cut(list('screens', 375), 12).entries()) await sheet(`phone${i}`, l, 248, 640)
for (const [i, l] of cut(list('screens', 1360), 12).entries()) await sheet(`desk${i}`, l, 505, 330)
await sheet('error', list('screens-error', 1360).slice(0, 26), 300, 210)
await sheet('empty', list('screens-empty', 1360).slice(0, 26), 300, 210)
await sheet('pair', ['test-results/screens-css/today-375-pair.png'], 762, 1390)
await b.close()
