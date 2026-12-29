import { writeFileSync } from 'node:fs'
import { createKit } from '../kit.mjs'

function diagram(title, description, height, parts) {
  return `<section>
<h2>${title}</h2>
<svg xmlns="http://www.w3.org/2000/svg" width="760" height="${height}" viewBox="0 0 760 ${height}" role="img" aria-label="${description}">
${parts.join('\n')}
</svg>
</section>`
}

function screens(p) {
  const stroke = (...points) => p.line(points)
  const button = (name, tone = 0) => p.rounded(10, 98, 68, 27, tone) + p.text(44, 111, name, 16)
  const phone = (x, y, name, marks) =>
    `<g transform="translate(${x} ${y})">${p.phoneScreen(0, 0, 88, 148)}${marks}${p.text(44, 169, name, 18)}</g>`
  const item = y => p.box(12, y, 16, 16) + stroke([12, y + 5], [28, y + 5]) +
    stroke([20, y], [20, y + 9]) + stroke([36, y + 3], [75, y + 3]) + stroke([36, y + 12], [59, y + 12])
  const status = (mark, message) => p.circle(28, 27, 32) + mark + p.text(44, 78, message, 16)
  return [
    phone(12, 12, 'Order list', p.text(11, 30, 'Orders', 17, 'start') + item(48) + item(77) + item(106)),
    phone(180, 12, 'Order details', p.text(44, 31, 'Order #42', 16) + item(49) +
      p.text(12, 81, 'Total', 15, 'start') + p.text(76, 81, '$8', 15, 'end') + button('Refund', 1)),
    phone(506, 12, 'Reason form', p.text(11, 31, 'Reason', 16, 'start') +
      p.rounded(10, 46, 68, 39) + stroke([18, 58], [69, 58]) + stroke([18, 68], [48, 68]) + button('Send')),
    phone(660, 12, 'Confirmation', status(stroke([36, 43], [42, 49], [53, 36]), 'Sent') + button('Done')),
    phone(367, 216, 'Error', status(stroke([44, 34], [44, 44]) + p.startMark(42.5, 49, 3), 'Over 30 days') + button('Back'))
  ]
}

function userFlow() {
  const p = createKit('fine', 40)
  const arrow = (...points) => p.line(points, { route: 'elbow', head: 'arrow' })
  const tap = (x, target) => p.text(x, 50, 'Taps', 16) + p.text(x, 68, target, 16)
  return diagram('User flow', 'Request a refund within 30 days or return to the order list.', 406, [
    ...screens(p),
    p.diamond(349, 32, 124, 108, 0),
    p.text(411, 75, 'Within', 18), p.text(411, 96, '30 days?', 18),
    arrow([100, 86], [180, 86]), tap(140, 'an order'),
    arrow([268, 86], [349, 86]), tap(308, 'Refund'),
    arrow([473, 86], [506, 86]), p.text(490, 69, 'Yes', 16),
    arrow([594, 86], [660, 86]), tap(627, 'Send'),
    arrow([411, 140], [411, 216]), p.text(433, 178, 'No', 16),
    arrow([367, 290], [140, 290], [140, 135], [100, 135]), p.text(254, 273, 'Taps Back', 16)
  ])
}

function journey() {
  const p = createKit('fine', 281)
  const arrow = (...points) => p.line(points, { route: 'elbow', head: 'arrow' })
  const step = (x, y, first, second, tone = 0) => p.rounded(x - 56, y - 29, 112, 58, tone) +
    (second ? p.text(x, y - 10, first, 18) + p.text(x, y + 10, second, 18) : p.text(x, y, first, 18))
  return diagram('User journey', 'Customer, Support and System hand off a refund request.', 330, [
    p.swimlane(12, 12, 736, 306, ['Customer', 'Support', 'System'], 105),
    step(197, 63, 'Requests', 'a refund'),
    arrow([197, 92], [197, 238]),
    step(197, 267, 'Opens a case'),
    arrow([253, 267], [354, 267], [354, 194]),
    step(354, 165, 'Checks the', 'order'),
    arrow([410, 165], [455, 165]),
    step(511, 165, 'Approves', 'the refund'),
    arrow([511, 194], [511, 238]),
    step(511, 267, 'Refunds $8', null, 1),
    arrow([567, 267], [612, 267]),
    step(668, 267, 'Emails a', 'receipt'),
    arrow([668, 238], [668, 92]),
    step(668, 63, 'Reads the', 'receipt')
  ])
}

function sequence() {
  const p = createKit('fine', 303)
  const participants = ['Browser', 'API', 'Worker', 'Payment service']
  const columns = [85, 281, 477, 673]
  const active = (i, top, bottom) => p.activationBar(columns[i] - 7, top, 14, bottom - top)
  const participant = (name, i) => {
    const x = columns[i]
    return p.rounded(x - 73, 12, 146, 46) + p.text(x, 35, name) + p.lifeline(x, 58, 511)
  }
  const message = (i, y, label, reply = false) => {
    const left = columns[i] + 7, right = columns[i + 1] - 7
    const points = [[left, y], [right, y]]
    return p.line(reply ? points.reverse() : points, { head: reply ? 'open' : 'arrow', dashed: reply }) +
      p.text((left + right) / 2, y - 16, label, 17)
  }
  return diagram('Sequence diagram', 'The payment service returns a transaction ID or declines the refund.', 578, [
    ...participants.map(participant),
    p.sectionFrame(12, 234, 736, 312, 'alt'),
    p.line([[12, 390], [748, 390]], { dashed: true }),
    p.text(108, 255, '[success]', 17, 'start'), p.text(108, 411, '[failure]', 17, 'start'),
    active(0, 84, 536), active(1, 101, 524), active(2, 156, 478), active(3, 211, 432),
    message(0, 101, 'Approve refund'),
    message(1, 156, 'Process refund'),
    message(2, 211, 'Refund $8 to card'),
    p.sticky(112, 134, 142, 75), p.text(183, 158, 'Use the original', 17), p.text(183, 179, 'payment method.', 17),
    message(2, 276, 'Transaction ID', true),
    message(1, 322, 'Paid', true),
    message(0, 368, 'Receipt', true),
    message(2, 432, 'Declined', true),
    message(1, 478, 'Payment failed', true),
    message(0, 524, 'Error message', true)
  ])
}

function states() {
  const p = createKit('fine', 497)
  const state = (x, y, name, tone = 0) => p.rounded(x - 53, y - 25, 106, 50, tone) + p.text(x, y, name)
  const transition = (name, x, y, ...points) => p.line(points, { route: 'elbow', head: 'arrow' }) +
    p.text(x, y, name, 16)
  return diagram('State diagram', 'A refund goes through review and ends with a payment or a rejection.', 205, [
    p.startMark(12, 38, 16), transition('Submit', 59, 29, [28, 46], [90, 46]),
    state(143, 46, 'Requested'),
    transition('Assign', 237, 29, [196, 46], [278, 46]),
    state(331, 46, 'In review'),
    transition('Approve', 425, 29, [384, 46], [466, 46]),
    state(519, 46, 'Approved'),
    transition('Pay', 607, 29, [572, 46], [642, 46]),
    state(695, 46, 'Paid', 1),
    transition('Reject', 398, 141, [331, 71], [331, 158], [466, 158]),
    state(519, 158, 'Rejected'),
    transition('Notify', 628, 141, [572, 158], [683, 158]),
    transition('Notify', 724, 108, [695, 71], [695, 146]),
    p.endMark(683, 146)
  ])
}

function dataModel() {
  const p = createKit('fine', 575)
  const relation = (x, y) => p.line([[x, y], [x + 80, y]]) +
    p.crowsFoot(x, y, 'right', 'one') + p.crowsFoot(x + 80, y, 'left', 'zeroOrMany')
  return diagram('Data model', 'A customer can have many orders. An order can have many refunds.', 204, [
    p.entityTable(12, 12, 192, 176, 'Customer', [
      ['id', 'PK', 'uuid'], ['email', '', 'text'], ['name', '', 'text'], ['created_at', '', 'timestamp']
    ]),
    relation(204, 108),
    p.entityTable(284, 12, 192, 176, 'Order', [
      ['id', 'PK', 'uuid'], ['customer_id', 'FK', 'uuid'], ['total', '', 'decimal'], ['placed_at', '', 'timestamp']
    ]),
    relation(476, 108),
    p.entityTable(556, 12, 192, 176, 'Refund', [
      ['id', 'PK', 'uuid'], ['order_id', 'FK', 'uuid'], ['amount', '', 'decimal'], ['state', '', 'text']
    ], true)
  ])
}

const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Refund diagrams in Fineliner</title>
<style>
@font-face{font-family:"Patrick Hand";src:url("../fonts/patrick-hand-latin-400-normal.woff2")}
body{margin:0;background:white;color:#212329;font-family:system-ui,sans-serif}
main{margin:auto;width:760px;padding:36px 20px 48px}
section+section{margin-top:48px}
h2{margin:0 0 14px 12px;font-size:17px;line-height:24px;font-weight:600}
svg{display:block}
</style>
<body>
<main>
${[userFlow, journey, sequence, states, dataModel].map(draw => draw()).join('\n')}
</main>
</body></html>\n`
writeFileSync(new URL('flows.html', import.meta.url), html)
