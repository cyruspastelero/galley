import { readFileSync, writeFileSync } from 'node:fs'

const index = JSON.parse(readFileSync(new URL('../icons/index.json', import.meta.url), 'utf8'))
const names = Object.keys(index)
const escapeHtml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

function figure(name) {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error('Expected an icon name in lowercase letters, digits and dashes')
  const source = '../icons/' + name + '.svg'
  return `<figure>
  <img src="${source}" width="64" height="64" alt="">
  <img src="${source}" width="28" height="28" alt="">
  <figcaption>${escapeHtml(name)}</figcaption>
</figure>`
}

const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fineliner icons</title>
<style>
@font-face{font-family:"Patrick Hand";src:url("../fonts/patrick-hand-latin-400-normal.woff2")}
body{margin:auto;max-width:1120px;padding:32px 16px;background:white;color:#212329;font-family:system-ui,sans-serif}
header{padding:0 0 24px 12px}
h1{margin:0;font-size:24px;line-height:32px;letter-spacing:-.6px}
p{margin:5px 0 0;color:#50555b;font-size:15px;line-height:22px}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));row-gap:20px}
figure{margin:0;display:grid;grid-template-columns:64px 28px;column-gap:8px;place-content:center;align-items:center;break-inside:avoid}
figcaption{grid-column:1/-1;text-align:center;font:18px/24px "Patrick Hand",sans-serif;color:#173651}
</style>
<body>
<header>
  <h1>Fineliner</h1>
  <p>${names.length} icons at 64 px and 28 px.</p>
</header>
<main>
${names.map(figure).join('\n')}
</main>
</body></html>
`

writeFileSync(new URL('icons.html', import.meta.url), html)
