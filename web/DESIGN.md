# Galley with Geist

Galley is a Markdown reader for people reviewing changes before publishing.
Keep the document in place as the reader moves between changes.

Colours, type and spacing follow [Geist](https://vercel.com/geist/introduction), Vercel's design system. Galley is not made
by or affiliated with Vercel, so it never shows their logo or name in the app.

## Tokens

`src/tokens.css` holds both HSL scales and their roles. Components use roles.
Set `data-theme` on the root. Use background-100 for the page, background-200
for the library and table headers. Draw each divider once in gray-400.
Gray-1000 carries the text and Galley mark. Gray-900 carries secondary text.

## Type

Use Geist Variable for prose and controls. Use Geist Mono Variable for code,
paths, keys and aligned numbers. Set document copy at 16/26, controls at
14/20 and small labels at 12/16. Headings use weight 600.

| Size/line (px) | Tracking (px) |
| --- | --- |
| 32/40 | -1.28 |
| 24/32 | -0.96 |
| 20/26 | -0.4 |
| 16/24 | -0.32 |
| 14/20 | -0.28 |

## Components

Publish uses gray-1000 with background-100 text. Copy has a single gray-400
ring. Edit shows a gray-100 fill on hover. Reserve red for errors and
destructive actions. Buttons are 32 or 36px tall with 6px corners.
Menus and dialogs use 12px corners and a shadow. Give keyboard focus a
blue ring with a 2px gap. Allow 44px touch targets.

Panels pair a 100 fill with a 400 border and a 900 icon. Use blue for
information, green for success, purple for notes, amber for warnings and
red for errors. Badges use a 200 fill and 900 text with a written status.

## The change bar

A numbered blue bar in the margin ends in a short foot pointing to the edit.
Use blue-700 in light mode and blue-900 in dark mode. Thicken the current
bar and match its number to the toolbar count. Keep the paragraph clear.
Press **n** or **p** to step through changes. Click the margin to edit that line.
