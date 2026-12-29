---
name: galley-template
description: Use when asked for a new Confluence page or doc of a common kind (overview, how it works, guide, reference, runbook, plan, spec, decision, incident review, meeting notes), for a page with subpages, for documentation of a whole system or project, or to make existing pages look alike.
---

# Uniform pages from Galley's templates

Readers find things faster when every runbook looks like every other runbook. The template decides the sections and their
order. You bring the facts.

## 1. Pick one

| The reader needs to | Template |
|---|---|
| Find their way: what this is, who to ask, which pages there are | `overview` |
| Understand something that exists | `technical` |
| Do one task | `guide` |
| Look up a setting, field, endpoint or command | `reference` |
| Fix something that is broken now | `runbook` |
| Agree on work to be done | `plan` |
| Review a design before it is built | `spec` |
| Know what was chosen, and why | `decision` |
| Learn from something that went wrong | `incident` |
| Know what a meeting decided | `notes` |
| All of it for one system: overview, how it works, guide, reference, runbook | `system` |
| All of it for one project: overview, plan, spec, first decision | `project` |

One page answers one of these. If the request needs two, make two pages and link them. Take `system` or `project` only when
there is something to say on most of its pages.

## 2. Make it

Honor the reader's path. If they gave you a folder, stay inside it. Use the real title with
`galley where "Payments" --in <folder> --json`. Only add `--mine` for an explicitly requested personal copy.
For `edit`, work in the existing doc. For `choose`, check the matches with the reader. For `create`, use the returned
`path` inside `root`. Check `galley list <folder> --json` for existing pages in the set before creating it.

```sh
galley new payments.md --template system --title "Payments" --json
```

A set makes `payments.md` and the pages in `payments/`, and lists those under `under`. Never copy the template's text by hand.

## 3. Fill it in

- Replace every `_Write: …_` with what it asks for. It is an instruction to you, and it must not stay on the page.
- Keep the headings, their order and the table columns as they are. That is what makes pages alike. Two things may change:
  you delete what stays empty, as below, and a heading that is itself an instruction gets your words, once for each group.
- Nothing to say in a section? Delete the section with its heading. Nothing for any row of a column? Delete the column. Never
  write "N/A", "TBD" or filler.
- A fact you weren't given goes under "Open questions" at the end of the page that needs it, with who can answer it. One about
  the whole set goes on the overview. A cell that needs it only says "Open". Don't make up owners, numbers or dates.
- `overview` always keeps the table with who to ask. `technical` always has its diagram.
- Add rows and steps as you need them. Delete the empty ones.
- In a set, delete a page that would stay empty or only repeat another one, and tell the reader.
- In a set, each fact has one home, and the other pages link to it: a setting and its value in the reference, what to do when
  something breaks in the runbook, a planned task in the guide, and how the parts behave in how it works. Where a sentence elsewhere needs a setting's value, name the setting
  and link to the reference.
- Keep the title. In a set it starts with the set's name, because two pages in a space can't have the same title.

Write the sentences with the galley-write skill, and draw with the galley-diagram skill.

## 4. Same look on every page

- **States:** `{status:neutral:To do}`, `{status:blue:In progress}`, `{status:green:Done}` or `{status:green:Live}`,
  `{status:yellow:Draft}` or `{status:yellow:Proposed}`, `{status:red:Blocked}`. No other colours for the same words.
- **Dates:** `{date:2027-01-31}`, never typed out in a table or a task.
- **Panels:** those the template has. Add one only for something a reader must not miss.
- **Headings:** sentence case, no emoji, no numbers in front.

## 5. An existing page

Make a new doc from the template beside it, and move the facts over one section at a time. What has no section keeps a section
of its own at the end. Then compare the two: every number, name, link, warning and `{kept:…}` line is there, or in your report
as left out. The reader decides when the old one goes. For many pages, use the galley-migrate skill.

## 6. Check

```sh
galley check payments.md payments/*.md --json
```

It names the line of every instruction that is left. Fix all warnings. Then report the pages, the sections you deleted and your open
questions.
