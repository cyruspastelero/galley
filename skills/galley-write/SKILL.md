---
name: galley-write
description: Use when asked to write, draft or update a doc, plan, spec, runbook, decision record or meeting notes that a person will read in Galley or that will end up in Confluence.
---

# Writing a doc with Galley

Galley shows a folder of Markdown files to the reader and turns them into Confluence pages. You write the file. The reader
reads it there and decides when it is published.

1. **Find the folder.** Use the one the reader names, or the one whose `AGENTS.md` mentions Galley. If there is neither, ask
   where docs go.
2. **Look before you create.** Run `galley list <folder> --json`. If a doc on this topic exists, edit that file.
3. **Learn the format.** Run `galley guide` once per session. It lists the blocks that become Confluence panels, statuses,
   decisions and tasks.
4. **Write it.** Start from a template with `galley new plans/export-queue.md --template plan --title "Export queue"`
   (`galley --help` lists the templates), or write the file directly. Fill in every section or delete it.
5. **Check it.** Run `galley check <file> --json` and fix every warning. It gives line numbers.
6. **Report** the path, what the doc says in a sentence or two, and anything you guessed or left open.

## Choosing Confluence components

A Confluence page has about 760 pixels for text, roughly 95 characters. Pick the block by what the reader needs from it.

| Component | Use it for | Keep it readable |
|---|---|---|
| Heading | Every section | Go down one level at a time. Say what the section says: "Refunds time out at 02:00", not "Overview" |
| Table | Comparing things that share the same fields | See below |
| Diagram | A flow, a sequence, or parts and how they connect | See below |
| Panel | The one thing a skimmer must not miss | A sentence or two, at most two panels per screen. `WARNING` and `CAUTION` only when something can go wrong |
| Expand | Logs, long examples, background | Give it a title that says what is inside. Never hide a decision, a risk or a step |
| Status | The state of a row or a project | One to three words. The same word and colour for the same state all through the doc. The word carries the meaning, not the colour |
| Decision | Something already settled | One per decision, with the reason |
| Action item | Work somebody will do | Name the owner and add a `{date:…}` |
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

**Diagrams.** Small ones show at their own size. A wide one is shrunk to 960 pixels, or 760 inside a list or an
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

If the shell can't find `galley`, write the Markdown file anyway and tell the reader the check didn't run. They can put the
command on the PATH with `npm link` in their Galley folder.
