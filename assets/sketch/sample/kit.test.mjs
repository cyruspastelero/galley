import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createKit } from '../kit.mjs'

for (const style of ['fine', 'brush', 'pencil']) {
  const draw = seed => createKit(style, seed)
  test(style + ' repeats a drawing only for the same seed', () => {
    const drawBox = seed => draw(seed).box(10, 20, 146, 51)
    assert.equal(drawBox(91), drawBox(91))
    assert.notEqual(drawBox(91), drawBox(92))
  })

  test(style + ' draws narrow and wide shapes without scaling the pen', () => {
    const kit = draw(24)
    for (const name of ['box', 'rounded', 'pill', 'diamond', 'database', 'document', 'cloud', 'circle', 'sticky', 'frame']) {
      for (const [width, height] of [[19, 12], [43, 125], [410, 85]]) {
        const svg = kit[name](0, 0, width, height, name === 'frame' ? 'Test' : undefined)
        assert.match(svg, /<path /)
        assert.doesNotMatch(svg, /NaN|Infinity|undefined|scale\(/)
      }
    }
    for (const name of ['person', 'browser', 'server', 'phone', 'lock', 'message', 'clock', 'spark']) {
      assert.match(kit.icon(name, 10, 10, 32), /<path /)
    }
  })

  test(style + ' handles repeated waypoints and keeps labels literal', () => {
    const kit = draw(12)
    for (const route of ['straight', 'elbow', 'curved']) {
      for (const head of ['arrow', 'dot', 'open']) {
        const svg = kit.line([[7, 12], [7, 90], [7, 90], [100, 83]], { route, head, dashed: true })
        assert.match(svg, /<path /)
        assert.doesNotMatch(svg, /NaN|Infinity|undefined/)
      }
    }
    assert.match(kit.label(20, 40, '<yes> & no'), /&lt;yes&gt; &amp; no/)
    assert.doesNotMatch(kit.frame(0, 0, 200, 80, '<script>'), /<script>/)
  })
}

test('invalid colours and non-finite coordinates cannot produce corrupt paths', () => {
  const kit = createKit('fine')
  assert.throws(() => kit.box(0, 0, 42, 25, 'bad'), RangeError)
  assert.throws(() => kit.circle(Infinity, 0, 20), RangeError)
  assert.throws(() => kit.line([[0, 0], [NaN, 40]]), RangeError)
})

test('the gallery can be rebuilt offline with three complete styles and readable type', async () => {
  const { readFile } = await import('node:fs/promises')
  const html = await readFile(new URL('index.html', import.meta.url), 'utf8')
  assert.equal(html.match(/<section /g).length, 3)
  assert.equal(html.match(/<svg /g).length, 12)
  assert.doesNotMatch(html, /<script|url\(["']?https?:|NaN|undefined/)
  for (const [, size] of html.matchAll(/font-size="([\d.]+)"/g)) assert.ok(Number(size) >= 14)
  for (const [, path] of html.matchAll(/url\("([^"]+)"\)/g)) {
    assert.match(path, /^\.\.\/fonts\/[\w-]+\.woff2$/)
    const font = await readFile(new URL(path, import.meta.url))
    assert.equal(font.toString('ascii', 0, 4), 'wOF2')
  }
})

test('every text colour clears 4.5 to 1 against its palette', async () => {
  const { readFile } = await import('node:fs/promises')
  const html = await readFile(new URL('index.html', import.meta.url), 'utf8')
  function luminance(hex) {
    const channels = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16) / 255)
    const [r, g, b] = channels.map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
    return r * .2126 + g * .7152 + b * .0722
  }
  for (const [section] of html.matchAll(/<section .*?<\/section>/gs)) {
    const ink = section.match(/<text [^>]*fill="(#[a-f0-9]+)"/)[1]
    const fills = new Set([...section.matchAll(/fill="(#[a-f0-9]{6})"/g)].map(match => match[1]))
    fills.delete(ink)
    for (const color of fills) assert.ok((luminance(color) + .05) / (luminance(ink) + .05) >= 4.5)
  }
})

test('flow parts resize without stretching the strokes or adding highlights', () => {
  function draw(seed, width, height) {
    const p = createKit('fine', seed)
    return [
      p.phoneScreen(0, 0, width, height), p.browserScreen(0, 0, width, height),
      p.swimlane(0, 0, width, height, ['A', 'B'], width / 4),
      p.lifeline(10, 20, height), p.activationBar(0, 0, 12, height),
      p.sectionFrame(0, 0, width, height, 'alt'), p.startMark(0, 0, width),
      p.endMark(0, 0, width), p.entityTable(0, 0, width, height, 'A', [['id', 'PK']]),
      p.crowsFoot(0, 0, 'left', 'one', width / 8), p.crowsFoot(0, 0, 'right', 'zeroOrMany', width / 8)
    ].map(part => {
      assert.match(part, /<path /)
      assert.doesNotMatch(part, /NaN|Infinity|undefined|scale\(|#ffd34b/)
      return part
    })
  }
  const small = draw(7, 112, 96)
  assert.deepEqual(draw(7, 112, 96), small)
  draw(7, 320, 210).forEach((part, i) => assert.notEqual(part, small[i]))
})

test('flow labels stay literal and relationship marks reject unknown ends', () => {
  const p = createKit('fine')
  const svg = p.entityTable(0, 0, 160, 120, '<entity>', [['<id>', 'PK']]) +
    p.swimlane(0, 0, 300, 100, ['<role>']) + p.sectionFrame(0, 0, 200, 96, '<tab>')
  for (const word of ['entity', 'id', 'role', 'tab']) assert.ok(svg.includes('&lt;' + word + '&gt;'))
  assert.throws(() => p.crowsFoot(0, 0, 'left', 'unknown'), TypeError)
  assert.throws(() => p.crowsFoot(0, 0, 'unknown', 'one'), TypeError)
})

test('the five refund diagrams use only Fineliner and highlight one or two things each', async () => {
  const { readFile } = await import('node:fs/promises')
  const html = await readFile(new URL('flows.html', import.meta.url), 'utf8')
  assert.match(html, /url\("\.\.\/fonts\/patrick-hand-latin-400-normal.woff2"\)/)
  assert.doesNotMatch(html, /<script|url\(["']?https?:|Shantell|Kalam|NaN|undefined/)
  const diagrams = html.match(/<svg .*?<\/svg>/gs)
  assert.equal(diagrams.length, 5)
  for (const svg of diagrams) {
    assert.match(svg, /font-family="Patrick Hand, sans-serif"/)
    assert.ok([1, 2].includes(svg.match(/#ffd34b/g)?.length))
    for (const [, size] of svg.matchAll(/font-size="([\d.]+)"/g)) assert.ok(Number(size) >= 14)
  }
})
