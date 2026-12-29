import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createKit } from '../kit.mjs'

const styles = [
  ['fine', 'Fineliner', 'A yellow highlighter picks out the key steps in blue ink.'],
  ['brush', 'Brush', 'The brush lays down a thick black line just off the edge of the colour.'],
  ['pencil', 'Pencil', 'Faint pencil lines show through the watercolour.']
]

function svg(description, height, content) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="${height}" viewBox="0 0 760 ${height}" role="img" aria-label="${description}">\n${content.join('\n')}\n</svg>`
}

function refund(style) {
  const p = createKit(style, 121)
  const arrow = points => p.line(points, { route: 'elbow', head: 'arrow' })
  return svg('Refund request and approval', 268, [
    p.pill(12, 99, 112, 70, 0),
    p.text(68, 123, 'Refund'), p.text(68, 144, 'request'),
    arrow([[128, 134], [158, 134]]),
    p.rounded(163, 89, 112, 90),
    p.icon('spark', 206, 98, 25),
    p.text(219, 137, 'Agent'), p.text(219, 158, 'checks'),
    arrow([[279, 134], [304, 134]]),
    p.diamond(309, 79, 156, 110),
    p.text(387, 134, 'Over $500?'),
    arrow([[387, 75], [387, 44], [456, 44]]),
    p.label(423, 26, 'Yes'),
    arrow([[387, 193], [387, 224], [456, 224]]),
    p.label(423, 205, 'No'),
    p.rounded(461, 13, 145, 62, style === 'fine' ? 0 : 2),
    p.icon('person', 473, 31, 25),
    p.text(550, 33, 'Person'), p.text(550, 54, 'approves'),
    p.rounded(461, 193, 145, 62),
    p.text(533, 213, 'Paid back'), p.text(533, 234, 'automatically'),
    arrow([[611, 44], [690, 44], [690, 93]]),
    arrow([[611, 224], [690, 224], [690, 175]]),
    p.pill(631, 99, 118, 70, style === 'fine' ? 0 : 1),
    p.text(690, 123, 'Customer'), p.text(690, 144, 'told')
  ])
}

function tree(style) {
  const p = createKit(style, 371)
  const fork = (x, y, gap, end) => [-1, 1].map(dir => {
    const branch = offset => x + offset * dir
    const label = gap > 100 ? [branch(gap * .79), y - 4] : [branch(gap + 16), y + 19]
    return p.line([[branch(46), y + 2], [branch(gap * .83), y + 20], [branch(gap), end]],
      { route: 'curved', head: 'open' }) + p.label(...label, dir < 0 ? 'Yes' : 'No')
  }).join('')
  return svg('Choosing how to refund a purchase', 340, [
    p.diamond(285, 9, 190, 94),
    p.text(380, 56, 'Has receipt?'),
    fork(380, 84, 187, 124),
    p.diamond(103, 130, 180, 92, 0), p.text(193, 176, 'Card used?'),
    p.diamond(477, 130, 180, 92, 0), p.text(567, 176, 'Order ID?'),
    fork(193, 202, 93, 270), fork(567, 202, 93, 270),
    ...['Refund to card', 'Refund in cash', 'Find the order', 'Ask for proof'].map((label, i) => {
      const x = [100, 286, 474, 660][i]
      const tone = i < 2 && style !== 'fine' ? 2 : 1
      return p.rounded(x - 78, 276, 156, 50, tone) + p.text(x, 301, label)
    })
  ])
}

function architecture(style) {
  const p = createKit(style, 592)
  const arrow = (points, dashed = false) => p.line(points, { route: 'elbow', head: 'arrow', dashed })
  return svg('Devices, refund processing and the external payment service', 306, [
    p.frame(12, 10, 146, 282, 'Clients'),
    p.frame(204, 10, 365, 282, 'Refund service'),
    p.frame(592, 155, 157, 137, 'External'),
    // Leave a small opening in each frame for the incoming and outgoing lines.
    '<path fill="white" d="M150 70h62v16h-62z M150 199h16v16h-16z M196 95h16v16h-16z M561 221h39v16h-39z"/>',
    p.icon('browser', 64, 55, 42), p.text(85, 116, 'Browser'),
    p.icon('phone', 65, 186, 40), p.text(85, 246, 'Phone'),
    arrow([[118, 78], [224, 78]]),
    arrow([[118, 207], [180, 207], [180, 103], [224, 103]]),
    p.rounded(230, 55, 120, 71, style === 'fine' ? 0 : 2),
    p.icon('server', 244, 73, 35), p.text(311, 91, 'API'),
    arrow([[355, 91], [412, 91]]),
    p.box(418, 59, 127, 64),
    p.text(481, 91, 'Job queue'),
    arrow([[481, 128], [481, 192]], true),
    p.label(520, 159, 'Jobs'),
    p.rounded(418, 198, 127, 62, 1),
    p.text(481, 229, 'Worker'),
    p.database(232, 184, 116, 89),
    p.text(290, 235, 'Database'),
    arrow([[290, 131], [290, 178]]),
    arrow([[414, 229], [354, 229]]),
    arrow([[550, 229], [612, 229]]),
    p.cloud(617, 190, 121, 87, 0),
    p.text(678, 228, 'Payment'), p.text(678, 248, 'service')
  ])
}

function parts(style) {
  const p = createKit(style, 819)
  const items = [
    ['box', 'Box'], ['rounded', 'Rounded box'], ['pill', 'Start / end'], ['diamond', 'Decision'], ['database', 'Database'],
    ['document', 'Document'], ['cloud', 'Cloud'], ['circle', 'Circle'], ['sticky', 'Sticky note'], ['frame', 'Group frame']
  ]
  const lines = [
    ['Straight', {}], ['Elbow', { route: 'elbow' }], ['Curve', { route: 'curved' }], ['Dashed', { dashed: true }],
    ['Arrow', { head: 'arrow' }], ['Open arrow', { head: 'open' }], ['Dot', { head: 'dot' }], ['Line label', {}]
  ]
  const icons = ['person', 'browser', 'server', 'phone', 'lock', 'message', 'clock', 'spark']
  return svg('Shapes, connectors and icons', 400, [
    ...items.map(([key, label], i) => {
      const x = 76 + i % 5 * 152, y = i < 5 ? 40 : 142
      const w = { circle: 51, sticky: 56, database: 68, frame: 110 }[key] ?? 91
      const h = { pill: 37, diamond: 61, frame: 54 }[key] ?? 51
      const title = key === 'frame' ? 'Group' : undefined
      return p[key](x - w / 2, y - h / 2, w, h, title) + p.text(x, y + 49, label, 16)
    }),
    ...lines.map(([label, options], i) => {
      const x = 47.5 + i * 95
      const path = i === 1 ? [[x - 29, 232], [x, 232], [x, 257], [x + 29, 257]] :
        i === 2 ? [[x - 30, 256], [x, 232], [x + 30, 250]] : [[x - 31, 245], [x + 31, 245]]
      return p.line(path, options) + (i === 7 ? p.label(x, 245, 'Yes') : '') + p.text(x, 281, label, 15)
    }),
    ...icons.map((key, i) => {
      const x = 47.5 + i * 95
      return p.icon(key, x - 17, 320, 34) + p.text(x, 378, key[0].toUpperCase() + key.slice(1), 15)
    })
  ])
}

function section([style, name, caption]) {
  return `<section id="${style}">
<header><h2>${name}</h2><p>${caption}</p></header>
${[refund, tree, architecture, parts].map(draw => draw(style)).join('\n')}
</section>`
}

const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Galley diagram samples</title>
<style>
@font-face{font-family:"Patrick Hand";src:url("../fonts/patrick-hand-latin-400-normal.woff2")}
@font-face{font-family:"Shantell Sans";src:url("../fonts/shantell-sans-latin-400-normal.woff2")}
@font-face{font-family:"Kalam";src:url("../fonts/kalam-latin-400-normal.woff2")}
body{margin:0;background:white;color:#212329;font-family:system-ui,sans-serif}
section{margin:auto;width:760px;padding:40px 24px 49px}
header{height:84px;padding-left:10px}
h2{margin:0;font-size:24px;line-height:32px;letter-spacing:-.6px}
p{margin:5px 0 0;color:#50555b;font-size:15px;line-height:22px}
svg{display:block}
svg+svg{margin-top:51px}
</style>
<body>
${styles.map(section).join('\n')}
</body></html>\n`
const page = new URL('index.html', import.meta.url)
writeFileSync(page, html)

// Run "node sample/build.mjs --png" on macOS for a one-section viewport per pen.
if (process.argv.includes('--png')) {
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  for (const [style] of styles) {
    const file = fileURLToPath(new URL(style + '.png', page))
    execFileSync(chrome, [
      '--headless', '--disable-gpu', '--disable-background-networking', '--disable-sync',
      '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND', '--no-first-run',
      '--hide-scrollbars', '--window-size=820,1640', '--virtual-time-budget=1500',
      '--screenshot=' + file, page.href + '#' + style
    ], { stdio: 'inherit' })
  }
}
