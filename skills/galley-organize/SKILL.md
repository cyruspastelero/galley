---
name: galley-organize
description: Use when asked to set up Galley on a folder that already has Markdown files, to tidy, sort, restructure, rename or delete docs, to rearrange Confluence pages, or to match local docs with pages that are already in Confluence.
---

# Organizing docs with Galley

Folders are the page tree. `payments.md` is the parent page of everything in `payments/`.

## A folder that already has files

1. Run `galley init <folder>`. It adds instructions for agents and changes none of the docs. An existing `AGENTS.md` keeps
   its text and gets a short section at the end.
2. Run `galley list <folder> --json` to see every doc, its title and its state.
3. Run `galley check` on the docs. Report the warnings. Fix them only if the reader asked for that.

## Moving and renaming

1. If the reader named both paths, go ahead. If you are choosing the paths, show the plan as a list of `from → to` first and
   wait for a yes.
2. Move each doc with `galley move <from> <to>`. The docs in the folder of the same name go with it. Links to and from every
   moved doc, and its pictures, keep working.
3. Don't use `mv` or `git mv`. They break links and pictures.
4. Give a folder of docs a parent: `payments.md` beside `payments/`, with a title and a line on what is inside.
5. Run `galley check` on what you touched and `galley list` once more. No doc should be missing.

Merging or deleting docs loses text, so ask about each one.

Nothing changes in Confluence until the folder is pushed. When the reader wants the pages rearranged there too, use the
galley-publish skill.

## Docs that are already in Confluence

| Where it is | Do this |
|---|---|
| Only in Confluence | `galley import <page address> --into <folder>`, or `--mine` for the reader's personal space |
| Here and there, with the same title | Nothing. Publishing finds the page and asks before it replaces it |
| Here and there, with different titles | Publish with `--page <page address>` |

Publishing needs the reader's go-ahead. Use the galley-publish skill.
