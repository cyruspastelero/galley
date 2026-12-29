---
name: galley-write
description: Use when asked to write, draft or update a doc, plan, spec, runbook, decision record or meeting notes that a person will read in Galley or that will end up in Confluence.
---

# Writing a doc with Galley

Galley shows a folder of Markdown files to the reader and turns them into Confluence pages. You write the file. The reader
reads it there and decides when it is published.

1. **Find the folder.** Honor the reader's path. A copied Galley reference gives an absolute `path`. For `kind: "document"`,
   edit that file. For `kind: "folder"`, work inside it. Otherwise find the docs folder whose `AGENTS.md` mentions Galley.
   If there are several, use the one named for the project or ask which one.
2. **Find the doc.** Run `galley where "Payments: Refund policy" --in <folder> --json` with the actual title. Add `--mine`
   only when the reader requested their synced personal space. Never enable sync for this. Resolve `path` under `root`.
   For `edit`, read that file. For `choose`, inspect `choices` and ask if several still fit. For `create`, check
   `galley list <folder> --json` for the topic under another title. Stop if the result conflicts with the reader's path.
3. **Learn the format.** Run `galley guide` once per session. It lists the blocks that become Confluence panels, statuses,
   decisions and tasks. Follow **Live edits** there for each document you edit. Start after the file exists, update
   your line as you work and finish your report even if you stop early.
4. **Write it.** For a new runbook, guide, plan or overview, use the galley-template skill. For other new docs use
   `galley new <file.md> --title "<title>"`. If the name is taken, rerun `galley where`. Use `linkToParent` as a relative
   Markdown destination where helpful. Only change the parent or move docs when asked.
   For a doc that is already there, first run `galley history <file> --json` and remember `current.version`. Change only your
   part. Afterwards run `galley history <file> --since <version> --json`: `gone` must hold only what you meant to take out. Put
   anything else back by hand, because it may be another agent's work.
5. **Check it.** Run `galley check <file> --json` and fix every warning. It gives line numbers.
6. **Report** the path, what the doc says in a sentence or two, and anything you guessed or left open.
   If the reader asks for a local link, run `galley link <file-or-folder> --json` and return its `url`.
   Use the running app. On `not-running` with Galley already open for this folder, ask the reader to save and restart
   the older app. Otherwise open the docs root once with `galley <docs-root>` if allowed, then retry.
   If you cannot open the app, give the reader the command.
   Never paste the private launcher or browser key into a reply.

## Page titles

Keep the reader's exact title. Leave existing titles and paths alone unless the reader asks you to change them.

- Name a new parent for its topic, like `# Payments`. Use sentence case and preserve proper names and acronyms.
- For a subpage, use `Parent: Child`. Copy the full parent title, add a colon and one space, then name the child in sentence case.
  Under `payments.md`, put `# Payments: Refund policy` in `payments/refund-policy.md`.
- Distinguish siblings by subject, like `Payments: Refund policy` and `Payments: Refund API`. Avoid generic titles like
  `Overview` and suffixes like `Draft` or `v2`. Pass the same title without the heading mark to `galley where` and `galley new --title`.

## Make it read like a person wrote it

A page reads as AI slop when it is padded, repeats itself, or is decorated. Write it as someone on the team who knows the
work and respects the reader's time:

- **Open with the point.** The first two sentences say what changed, was decided or is needed, and for whom. Use the real
  numbers, names and dates.
- **Say each fact once.** Give it one home, where the reader who needs it will look. A date in the table isn't repeated in
  the introduction, a task and a panel. When the page is done, look for each date and number, and keep one.
- **Write only what you know.** Everything on the page comes from the reader, the code or a source you checked. Advice,
  reasons and consequences count too: if nobody told you, leave it out. Write a gap as an open question, with who can
  answer it.
- **Explain in paragraphs.** Two or three connected sentences carry a reason. Bullets are for three or more separate items.
- **Let content earn its heading.** A section has at least a short paragraph, a list or a table. Join one-line sections to
  their neighbour. Headings are specific and in sentence case, without emoji.
- **Keep formatting quiet.** Most of the page is plain text. A page of one or two screens needs about two kinds of component.
  Bold marks the few words somebody scans for.
- **Use everyday verbs.** "Uses", "is", "fixes" and "lets you". Vary the length of sentences, and write the way you'd
  explain it to a colleague.
- **Stop when it's said.** The last line is the last useful fact. There is no summary, conclusion or "next steps" that
  repeats the page.

| Slop | Better |
|---|---|
| This document provides a comprehensive overview of our new export solution. | Exports over 50,000 rows time out, so from 2 February they run on a queue. |
| 🚀 **Key benefits:** improved reliability, enhanced user experience | 212 exports failed in November. On a queue, a long export can't time out. |
| It's not just faster, it's a whole new way to export. | Customers get an email with a link instead of waiting on the page. |
| Various stakeholders will be engaged as appropriate. | Priya decides by 9 January whether the link needs a login. |

### The second read

Before you report, read the page once as a busy colleague and fix what they would notice:

| Look for | Do this |
|---|---|
| "Not just X, but Y", or a denial nobody asked for | Say Y. Keep a contrast when both halves tell the reader something |
| A last line that names the lesson: "This matters because…", "Overall…" | Cut it |
| A run-up: "Here's what you need to know", "This page covers…" | Start with the fact it announces |
| Three items where the third is filler | Keep the real ones |
| An ending that explains the importance: "…, highlighting the need for…" | Stop after the fact, or give the actual result |
| "Serves as", "features", "robust", "crucial", "seamless", "leverage" | "Is", "has", or the detail behind the praise |
| `**Speed:** Speed is better` in every bullet | A sentence, or a table when readers compare |
| Dashes joining clause after clause | A full stop, "because", "so" or "if" |
| "May potentially", "it could be argued" | One "may", and only when it is uncertain |
| A first sentence that repeats its heading | Start with the second sentence |
| "An error was made", "it was decided" | Name who, when the reader needs to know |

One of these alone can be fine. Several in a passage mean it needs rewriting. While you fix the wording, keep every number,
name, date, quotation, warning and limit exactly as it was, and keep "may" and "will" apart. When the page is the reader's
own text, keep their voice and change only what you were asked to change.

These checks draw on [humanizer](https://github.com/blader/humanizer) by Siqi Chen (MIT). If that skill is installed, use it
for this read.

## Choosing Confluence components

A Confluence page has about 760 pixels for text, roughly 95 characters. Pick the block by what the reader needs from it.

| Component | Use it for | Keep it readable |
|---|---|---|
| Heading | Every section | Go down one level at a time. Say what the section says: "Refunds time out at 02:00", not "Overview" |
| Table | Comparing things that share the same fields | See below |
| Diagram | A flow that branches, a sequence, or parts and how they connect | A straight line of steps is a sentence or a numbered list. See below |
| Panel | The one thing a skimmer must not miss | A sentence or two, at most two panels per screen. `WARNING` and `CAUTION` only when something can go wrong |
| Expand | Logs, long examples, background | Give it a title that says what is inside. Never hide a decision, a risk or a step |
| Status | The state of a row or a project | One to three words. The same word and colour for the same state all through the doc. The word carries the meaning, not the colour |
| Decision | Something already settled | One per decision, with the reason and what was turned down |
| Action item | Work somebody will do | Name the owner and add a `{date:…}` |
| Table of contents, `{toc}` | A long reference page or runbook people jump around in | At the top, on pages with about six headings or more |
| Child pages, `{children}` | A parent page | One line on what the section covers, then the list. Don't write the list by hand |
| Columns, `{columns}` | Two or three short things read side by side, such as before and after | A few lines each. Tables, code and wide diagrams need the full width |
| Code block | Commands, config, output | Always name the language. Break lines over about 90 characters |

**Tables.** Galley sets the widths. A table is 760 pixels wide, or 960 when five or more columns need the room, and a column
with more text gets more of it. Only very long words push it wider. You can't set them by hand, so shape the content instead:

- Two to five columns read well. With more than seven, `galley check` tells you. Split the table, or turn it on its side.
- Put what the reader looks up in the first column, and keep it short.
- Keep cells to a phrase. If a cell needs two sentences, a list, or a code block, use headings and text instead.
- Avoid long unbroken strings such as URLs, because they take room from the other columns or break in the middle. Link a
  short label.
- Right-align numbers with `---:` and put the unit in the header: `Time (ms)`.
- One row, or two columns of label and value, is usually a list.

**Diagrams.** Draw them with the galley-diagram skill, which has the shapes, icons and examples. Small ones show at their
own size. A wide one is shrunk to 960 pixels, or 760 inside a list or an
expand, and its labels shrink with it:

- Use `flowchart TD` for more than four steps in a row. `flowchart LR` grows wide fast.
- Stay under about 12 boxes. Split a bigger one into an overview and a detail.
- Label boxes in one to four words, and label the arrows that carry a condition.
- Use `flowchart` for steps, `sequenceDiagram` for calls between systems, `stateDiagram-v2` for states, and `erDiagram` for data.
- Put numbers in a table. Use `pie` or `xychart-beta` only when the shape of the numbers is the point, and say it in the text.
- Say in the sentence before it what the diagram shows, and add an `accTitle:` line. It becomes the picture's description.

**Pictures** are shown up to 760 pixels wide. Crop a screenshot to the part that matters, and always write alt text.

**Page length.** Put the answer or the decision in the first screen. When a page passes about five screens, move the detail
to child pages in a folder with the same name.

## When you are done

Stop there. Publishing is a separate request: use the galley-publish skill when the reader asks for it.

If the shell can't find `galley`, follow the reader's path and the surrounding docs. Ask if the destination is unclear.
Tell the reader which checks you couldn't run.
