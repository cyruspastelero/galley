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

Stop there. Publishing is a separate request: use the galley-publish skill when the reader asks for it.

If the shell can't find `galley`, write the Markdown file anyway and tell the reader the check didn't run. They can put the
command on the PATH with `npm link` in their Galley folder.
