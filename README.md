<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="docs/images/logo.svg" alt="Galley" height="52">
  </picture>
</h1>

[![CI](https://github.com/cyruspastelero/galley/actions/workflows/ci.yml/badge.svg)](https://github.com/cyruspastelero/galley/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache_2.0-blue)](LICENSE)
![Node 22.22.2, 24.15 or 26+](https://img.shields.io/badge/node-22.22.2%20%7C%2024.15%20%7C%2026%2B-171717)

**Edit Confluence docs locally, with your coding agent.**

Galley opens a folder of Markdown files in your browser. Import a Confluence page or folder, let your agent
edit the files alongside your code, then review the diff and send back the changes you choose.

For local edits, the agent only needs file access. It can work without a Confluence MCP server, a token or even a running
Galley instance. Galley uses your account when you connect to Confluence Cloud. You can also use it with
plain Markdown and skip the connection entirely.

[Get started](#get-started) · [Update a folder](#update-originals-in-a-folder) · [Edit diagrams](#diagrams-drawn-by-hand) · [Follow live edits](#follow-an-agents-edits)

![An agent adds a doc, edits it, and the reader steps through the marked changes and publishes the page](docs/images/demo.gif)

<sub>Galley with sample documents and a simulated Confluence site.</sub>

## Get started

Use [Node.js](https://nodejs.org) 22.22.2 or later in the 22 line, 24.15.0 or later in the 24 line, or 26 and up.
Install [Galley 0.11.0](https://github.com/cyruspastelero/galley/releases/tag/v0.11.0) from GitHub.

```sh
npm install -g https://github.com/cyruspastelero/galley/releases/download/v0.11.0/galley-docs-0.11.0.tgz
galley init ~/docs
galley ~/docs
```

Already have a Markdown folder? Run `galley /path/to/docs` to open it in place. Run `galley init /path/to/docs`
to add the agent guides and skills. It appends a short section to an existing `AGENTS.md`.

To update later, save your edits, run `galley update`, then restart Galley. On 0.10.0 or earlier, run the `npm install`
line above once. If you run Galley from source, `galley update` changes nothing and prints the commands to use.

Updating doesn't change the [agent skills](#working-with-agents) you already have. Run `galley init <docs-folder>`, or
`galley skills` for the ones in your home folder. It adds new files and names each one that differs from the current version.
Delete those, unless you changed them yourself, and run it again.

<details>
<summary>Run the sample handbook from source</summary>

Install [pnpm](https://pnpm.io/installation), then run the following commands.

```sh
git clone https://github.com/cyruspastelero/galley.git
cd galley
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

</details>

## How it works

Suppose the refund policy changes. Open **My docs**, [import the folder](#bring-in-pages-you-already-have)
and give your coding agent a task like this one.

> The automatic refund limit dropped from $500 to $250. Update the policy, the support guide and the
> flowchart in this folder. Leave the edits local and give me a Galley link to each file.

1. **Work in files.** Codex, Claude Code, Cursor or a script can edit the same Markdown you see in Galley.
2. **Review changes.** Open a local link to see the rendered page. Numbered marks take you to the edits.
3. **Send the pages you choose.** Use **Update original** for one copy or **Bulk update originals** for a folder.
   Compare each page with the current Confluence version before you send anything.

For a new document, choose **Publish** to create a page under your account, or **Copy** to paste it into an open editor.

### Follow an agent’s edits

[Watch the Live edits demo](https://github.com/cyruspastelero/galley/releases/download/v0.5.0/galley-live-edits.mp4)

Open **Live edits** above **Go to** in the sidebar. Choose an agent to open its document at the reported line.
The green marker moves as the agent reports its position. Choose the agent again to jump there. You can keep
reading elsewhere while the agent works.

You see saved text. Agents report their own names and positions. **Changed on disk** lists recent saves
without guessing who made them. A blue mark in the margin shows what changed.

### See what the agent changed

Press <kbd>n</kbd> and <kbd>p</kbd> to move between changes. If you were typing while the agent saved the same file,
Galley asks which version to keep.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/reader-dark.png">
  <img src="docs/images/reader.png" alt="A plan with two numbered bars in the margin, next to the paragraph and the table that changed">
</picture>

### Edit with the page beside you

Markdown on the left, the finished page on the right. Your changes save to the same file the agent uses.

![The Markdown source of a plan next to the rendered page](docs/images/edit.png)

### Diagrams drawn by hand

Galley draws every `mermaid` block in one pen, so flows, decision trees and architecture look like they belong together.
Agents write plain Mermaid and pick from [the shapes and icons](docs/diagrams.md).
To place every box yourself, draw it in [Galley Graph](https://github.com/cyruspastelero/galley-graph) and link its picture in your doc.

![A refund request drawn by hand: an agent checks it, and a person approves anything over $500](docs/images/diagrams/example-flow.svg)

The diagram above comes from this Mermaid block in the Markdown file.

```
flowchart LR
  request([Refund request]) --> check[sketch:robot Agent checks]
  check --> over{Over $500?}:::key
  over -->|Yes| approve[sketch:person Person approves]
  over -->|No| paid[Paid back automatically]
```

| Architecture | User flow |
|---|---|
| ![Browser and phone call an API, which uses a database and a worker](docs/images/diagrams/example-architecture.svg) | ![Screens of an order app, with a decision between them](docs/images/diagrams/example-user-flow.svg) |
| **Swimlanes** | **Data model** |
| ![Who does what for a refund: customer, support and system](docs/images/diagrams/example-journey.svg) | ![Customer, order and refund tables with their keys](docs/images/diagrams/example-data-model.svg) |
| **Decision tree** | **Sequence** |
| ![Questions that lead to one of four ways to pay a refund](docs/images/diagrams/example-decision-tree.svg) | ![Browser, API and payment service exchange messages](docs/images/diagrams/example-sequence.svg) |

To change the limit, choose **Edit diagram**, click the decision and change **Over $500?** to **Over $250?**
in **Words**. Choose **Done**, then open the Markdown editor. The new amount is in the same Mermaid block,
so your agent can pick up where you left off. The visual editor also supports shapes, icons, arrows and highlights.

### Restore a previous version

Several agents can work side by side, and one may write over another. Galley keeps the versions it sees on your computer.
Choose **History** in a doc's menu to see when it changed and what, and **Restore this version** to put one back. The text it
replaces is kept too.

Agents have the same on the command line, also while the app is closed. They note the version before an edit, and afterwards
`galley history <file.md> --since <version>` shows them whether somebody else wrote in between and what is gone from the doc.

Galley keeps what it sees while the app is open, and the text of every doc that one of its commands reads or changes. It
keeps 90 days, and always the newest 20 versions of each doc.

![The history of a plan: the times on the left, and on the right what an agent took out, crossed out](docs/images/history.png)

### Publish as yourself

Pick a space and a parent page once. Galley uploads the diagrams and pictures, and remembers which page belongs to which
file. If somebody has edited the page in Confluence since, it stops and asks before replacing anything.

![The publish panel after creating a page, showing whose account created it](docs/images/publish.png)

### Or paste it

**Copy** puts the doc on your clipboard as Confluence blocks, so panels, statuses, dates, expands, decisions, action
items, tables and code arrive as the real thing. A paste can't carry pictures, so each one leaves a numbered marker and
gets its own copy button.

Here’s the sample plan after one paste into Atlassian's editor.

![The same plan in Atlassian's editor, with native panels, statuses, tasks and a table](docs/images/confluence.png)

## Navigate your docs

Drag the right edge of the library to see long folder names. Galley remembers the width. You can also focus the
divider and press the arrow keys. Double-click to reset it.

To tidy a long library, click **Collapse all folders** above the tree. Click it again to expand them all. Folders stay
collapsed when you search or switch views, except the ones that hold the open document.

### Arrange pages and folders

In **My docs**, drag a page or folder to where you want it. A line shows that it goes between two items. A box shows
that it goes inside one. Pages under it come along, links between your docs keep working, and linked pages stay linked.

With the keyboard, focus an item and hold **⌥** (**Alt** on Windows and Linux). Use ↑ and ↓ to change the order, → to move
it into the item above, and ← to move it out.

Putting an item in another folder moves its files. If the name is already taken there, nothing moves and Galley tells you.
The order itself is saved in Galley's settings on this computer, so it isn't shared with the folder. The **Confluence** view keeps the order your space has.

### Go to a folder or file

Click **Go to** at the bottom of the library or press **⌘ K** (**Ctrl K** on Windows and Linux). Expand a branch
with its arrow, type a name, or paste a path copied from Galley. Items at the same level line up, even when one
has children. The path below the tree opens the selected item's containing folder.

Click a page title to read it. If the page has children, **Open folder** beside it shows the contents.
Use ↑ and ↓ to move, ← and → to collapse or expand, and Enter to open. Shift+Enter opens a page's folder.
Choose **Actions** for tasks such as renaming or publishing the current document.

### Find text in a document

Search the library by title, path or a phrase. Galley looks in **My docs** and your local Confluence copy.
It shows up to 50 results, with exact titles first. If two documents have the same title and folder, check their
filenames. The link icon beside a result lets you copy its local link or path.

Use ↑ and ↓ to pick a result and Enter to open it. A match in the text takes you to the matching passage.
Press Esc in the search field to return to the folder tree with the open document in view.

### Give an agent a folder or document

1. Click the link icon beside a folder or document in the library. If the row represents both, choose **Folder** or **Document**.
2. Click **Copy for agent** and paste the result into your request. Try “Organize just this folder. Keep the links working
   and leave the changes here for review.”
3. To share just one detail, copy the path, local ID or **local link**. The local ID is a file URI. The link opens the
   item in Galley on this computer. Synced items also show a Confluence page or folder ID.

Agents can use a copied folder ID with `galley list "<localId>" --json` or `galley where "Title" --in "<localId>" --json`
even when the app is closed. Paths and local IDs change when you move files. Copy a fresh reference after a move. Only share it with someone you
trust to see the folder names on your computer.

### Export a folder

Open a folder, or click the link icon beside it and choose **Folder**. Then pick one:

- **Download ZIP** gives you one file to send to somebody.
- **Save to Downloads** makes a plain folder of Markdown files. An earlier export is never replaced.

Both have the docs, the page above them, and the pictures and files they use, laid out so the links between them work.
From outside the folder, only pictures come along. Galley tells you when it leaves out another linked file.
Diagrams stay as code. Parts that only a Confluence page has are named in words. Your docs in Galley don't change.

```sh
galley export docs/plans                            # makes plans.zip here
galley export docs/plans --out ~/Desktop/plans      # makes a folder of Markdown files
```

## Connect Confluence

Connect to import, compare, sync or publish pages. You can read, edit and copy local files without connecting.

1. Create an API token in your [Atlassian account settings](https://id.atlassian.com/manage-profile/security/api-tokens).
2. Run `galley connect`, or press **Publish** in the app. On macOS the token is saved in your Keychain. On other systems,
   set `GALLEY_CONFLUENCE_SITE`, `GALLEY_CONFLUENCE_EMAIL` and `GALLEY_CONFLUENCE_TOKEN`.
3. Choose a space and a parent page the first time you publish.

You can connect more than one site, such as your own and your company's. Each keeps its own account. Galley uses the site a
doc's page is on, and asks you when a doc doesn't have one yet.

Folders match the page tree. `payments.md` is the parent of everything in `payments/`. Links between docs become page
links once both are published.

If the space already has a page with the same title, Galley shows it to you and asks before replacing anything. To update a
page with a different title, run `galley publish plan.md --page <page link>`.

<details>
<summary>Scopes for a limited token</summary>

For publishing, use `read:confluence-user`, `read:space:confluence`, `read:page:confluence`, `write:page:confluence`,
`read:attachment:confluence` and `write:confluence-file`.

To import or push, also add `read:hierarchical-content:confluence` and `readonly:content.attachment:confluence`.

Include [`read:folder:confluence`](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-folder/#api-folders-id-get)
when importing a folder or working with existing Confluence folders. A push that trashes pages needs
`delete:page:confluence`. Replace may need extra read permissions to check what belongs to a page.

</details>

## Bring in pages you already have

In **My docs**, choose **Import from Confluence**. Paste the full address of a page, folder or space from your browser.
If you see **Import from**, select **Page, folder or space URL** first.

```sh
galley import https://acme.atlassian.net/wiki/spaces/ENG/pages/123/Payments --into ~/docs
galley import https://acme.atlassian.net/wiki/spaces/ENG/folder/456 --into ~/docs
```

Galley saves the pages you can read as Markdown, with pictures and matching subfolders. Each import can include up to
500 pages. A space address starts at the space's home page. `galley import --mine --into ~/docs` copies your personal space.

Run it again to refresh. Docs you haven't edited are updated. Docs you have edited are left alone, and so are docs written
here that hold more than their page can, such as diagram source.

### Sync an imported folder

1. After importing a folder, choose **Open folder**. You can also open any of its linked pages in **My docs**.
2. Choose **Sync folder** → **Check for changes**. Galley brings in new and changed pages under that folder.
   It keeps your edits and any local copies of pages that left the folder.
3. Under **Local edits**, choose **Review changes** to compare one copy with its original. Nothing goes to Confluence
   until you approve an update. **Bulk sync** stays in your personal space.

### Update originals in a folder

1. In **My docs**, click a folder name. If the row also has a page, click the folder icon beside its title.
   The arrow expands or collapses the tree.
2. Choose **Bulk update originals**. The progress bar shows how many linked copies Galley has checked
   in that folder and its subfolders. The filename below it tells you which copy Galley is reading.
   Galley then compares changed copies with Confluence. Click a document to see the current page on
   the left and your proposed text on the right.
3. Check the destination and select the pages to send. Choose **Update 2 originals** for two selected pages.
   **Stop after this page** leaves the rest unsent.

![A folder review with two selected originals. The launch plan changes from 10 teams to 50.](docs/images/bulk-update-originals.png)

Only copies with a verified source can update a page. That includes shared pages you can edit. When eligible
pages span multiple spaces, the checkboxes start empty. Unlinked documents, unchanged copies and files outside
the folder stay out of the update. A separate `plans.md` next to `plans/` is outside that folder.

Galley keeps the original URLs and history. It never creates, moves, replaces or deletes pages in this action.
If a copy needs attention, choose **Open document** to review it separately. Use **Check again** to refresh the list.

| What you want to do | Where to go |
|---|---|
| Bring new or changed pages into an imported folder | **My docs → Sync folder** |
| Send selected edits back to the original pages | **My docs → Bulk update originals** |
| Review a reorganization in your personal space | **Confluence → Bulk sync** |

### Send a local edit back to its source

1. Open the page in **Confluence** and click **Copy to My docs** in the toolbar. The copy opens automatically.
   If you imported a page by URL, click **Open in My docs** on the results screen.
   **Copied from** shows the original page, site, space and any parent pages Galley could read. Click the title to open it.
2. Edit the copy, then choose **Update original**. Compare the current Confluence page on the left with the proposed
   title and text on the right. The arrows jump between changes. Confirm to keep the existing address, author and history.
3. To create a new page under your account in your personal space, choose **Replace original**. Review the comparison,
   then check what moves and what will be lost. Galley verifies the new page before moving the old one to the trash.
   The local copy follows the new address.

You can update a shared page you have permission to edit. Bulk sync stays in your personal space. If the source or copy
changes during review, reopen the comparison. Resolve any unsent changes in the Confluence tab first.

If an older copy has no **Copied from** link, open it in **My docs** and choose **Link original…**.
Paste the full page address from your browser and click **Check page**. Check the site, page and location, then
choose **Link original**. Your draft stays in place. Linking saves the page address locally and leaves Confluence
unchanged. Use **Update original** or **Replace original…** to review what you want to send.

Markdown can't hold everything a Confluence page can, such as macros, text colours and inline comments. Galley remembers
those, and shows a macro as a card with its name (`{kept:jira macro}` in the file). When you publish, every block you didn't
touch goes back exactly as it was. Only the blocks you edited are written again from Markdown. If one of them would lose
something, Galley names the block and what it would lose, and waits for you to decide. It doesn't count column widths and
table layout, and publishing resets those in the tables you edited.

### Keep a copy of your personal space

```sh
galley sync ~/docs          # copies your personal space the first time, and brings what changed after that
galley sync ~/docs --off    # stops, and leaves the docs as they are
```

The app then has two views. **Confluence** is the copy of your space, with the same pages in the same order. **My docs**
is everything else in the folder. It stays on your computer, arranged the way you like. Syncing only brings changes here.
You choose when to send changes. If a page changed on both sides, Galley keeps both versions and asks you.

If a page is deleted in Confluence, your copy stays. Choose **Put back or delete…** to put it back as a new page, after
a review, or to delete the copy too. A page that is put back gets a new address, without the old comments and history.

To move a local document, open it in **My docs** and choose **Add to Confluence**. Search by name or path, or click
**Folders** to hide pages. Select a folder, parent page or the top of your personal space. Check the full path, then
choose **Add and review**. The document and its children move into your local copy. You approve the online changes
separately. If syncing is off, the move stays local.

**Moving into the personal copy clears source links immediately**, including links on child documents.
To keep the existing Confluence pages, leave the files in **My docs** and use **Update original** or
**Bulk update originals**.

Pages imported with Galley 0.2 or earlier have nothing remembered yet. For those, Galley asks before it replaces a page with such parts.

## Rearrange here, then push

After an agent rearranges your documents, open the **Confluence** tab and choose **Bulk sync**. Pick **Entire space**
or **One folder**. Search for a folder by name or path, then click **Check for changes**. During review, choose
**Change** to pick a different location and check again. You can also open **Bulk sync this folder** from a folder
link or its copy dialog. A folder includes its parent page and all the pages below it.

Galley brings in changes from Confluence first. It shows the current step and page counts as it works. Review the
outgoing changes before you approve them. Unchanged pages are skipped. A move across the selected folder’s boundary
needs a review of the entire personal space. Bulk sync leaves **My docs** and team spaces alone.

For a new group of pages, put a parent document like `payments.md` beside `payments/`. A plain local directory
doesn't create a Confluence folder. If you picked an existing Confluence folder, add the documents directly inside it.

```sh
galley bulk-sync ~/docs                            # review your personal space
galley bulk-sync ~/docs/confluence/overview/plans    # review a single folder
galley bulk-sync ~/docs/confluence/overview/plans --apply <approval>
```

Use the same folder and approval code when you apply a plan. Add `--json` for an agent. Progress stays out of the JSON.

**Use `bulk-sync` to scope a review to one folder.** Running `galley push` or `galley sync` from a subfolder of the
synced copy still covers the whole personal space.

Once your pages are here, edit them, move them into other folders, add new ones and delete old ones. Confluence doesn't
change while you work. Use **Review** on your personal copy or **Push to Confluence** for a folder without a synced copy.

```sh
galley push ~/docs                      # shows what would change, and changes nothing
galley push ~/docs --apply <approval>   # makes exactly those changes
```

The plan lists every page to create, move, update and delete. If a doc or a page changes after you saw the plan, Galley
stops and shows you a new one. It leaves out pages that someone else edited, and tells you why. Deletes come last, and only
if everything before them worked.

Under **Needs attention**, choose **Review changes** to compare a linked page side by side, or **Open document**
to fix a title, missing picture or location. For a conflict, **Use Confluence’s version…** asks before saving your
local copy in the trash. Choose **Check again** to refresh the list. Only the ready changes go to Confluence.

Push and Bulk sync can only trash pages **you created in your personal space**. You can restore them from the space’s trash.

Docs with diagrams have to be pushed from the app, because the terminal can't draw them.

## Update or replace a page

**Update page** keeps the address, creator and history. **Replace** creates a page under your connected account.
Open the document and choose **Replace**, or **Replace with a fresh page** in its menu. Check who will create the
new page and what will happen to the old one.

```sh
galley replace plan.md                      # shows who is listed, what happens and what is lost
galley replace plan.md --apply <approval>   # does it
galley replace plan.md --change-author      # review trashing a different creator’s original in your personal space
galley replace plan.md --change-author --apply <approval>
galley replace plan.md --cancel             # preview cancelling an unfinished replacement
```

Galley makes the new page, copies the text, pictures and files, compares the two, moves the child pages over, and only then
puts the old page in Confluence's trash. The page gets a new address, and its comments, likes and history don't come along.
If someone else created the original in your personal space, you must also approve moving their page to the trash.
That permission applies to this replacement alone. Galley never trashes an original in a team space.

If it stops halfway, run it again to finish the same new page. When cancellation is still available, `--cancel` shows
what goes and `--cancel --apply <approval>` does it. Once the doc has the new page, you can only finish.

## Clean up an old space

`galley survey` lists what needs work in the docs you imported: draw.io diagrams, empty and duplicate pages, broken links, old
pages and pages that are buried too deep. It changes nothing. With `--authors` it also asks Confluence which pages list
somebody besides you.

The goal for diagrams is that every old one becomes one you can edit in Galley. Confluence gets it as a picture.

draw.io diagrams come along with an import or a sync, in `assets/`. `galley diagrams` lists the boxes and arrows of one and
drafts it in Mermaid. After an agent redraws it, `--against` answers same, different or not fully compared, and lists why. It
compares flowcharts only, and other kinds need your eye. Galley can't read Gliffy, Lucid or pasted pictures. An agent redraws
those from the picture, and the old one stays until you have compared the two.

Ask your agent to clean up the space, and the `galley-migrate` skill has it agree on a plan with you first, then work in
batches.

## Working with agents

`galley init` writes an `AGENTS.md` that teaches the format, and a `CLAUDE.md` that points to it. Most coding agents read
one of them when they open the folder. It also adds six skills, for Claude Code in `.claude/skills` and for Codex in
`.agents/skills`:

| Skill | The agent uses it to |
|---|---|
| [`galley-write`](skills/galley-write/SKILL.md) | Write a doc that doesn't read like AI, pick the right Confluence blocks, and check it |
| [`galley-template`](skills/galley-template/SKILL.md) | Pick a template, fill it in, and keep pages of one kind alike whichever model writes them |
| [`galley-diagram`](skills/galley-diagram/SKILL.md) | Draw flows, user flows, decision trees and architecture in one hand-drawn style, and make new icons |
| [`galley-publish`](skills/galley-publish/SKILL.md) | Publish, import or push, and stop to ask before a page is replaced or deleted |
| [`galley-organize`](skills/galley-organize/SKILL.md) | Set up a folder you already have, move docs, match them to pages |
| [`galley-migrate`](skills/galley-migrate/SKILL.md) | Clean up a whole space: agree on a plan, rewrite in batches, redraw draw.io diagrams |

**Several agents can work in one folder at the same time.** Each doc is a file of its own, so agents that write different docs
don't get in each other's way. If two want the same new name, the first gets it and the other is told to choose another.
Moves take turns, so links between docs keep working. Give each agent its own doc where you can: Galley can't stop two
programs from writing over each other in one file. If it happens, the [history](#restore-a-previous-version) shows what is gone and has
the text to put back.

Run `galley skills` to install them in your home folder, so agents can use Galley from any project.

**Live edits** works with agents that follow `galley guide`. After upgrading, save your drafts, restart Galley
once and run `galley init <docs-folder>` to add instructions to an existing folder. Galley preserves customized
skills. If your agent already has its own instructions, ask it to follow the **Live edits** section of `galley guide`.

An agent runs these commands as it works. It uses its own name, the line in the Markdown file and the
`id` from the first command.

```sh
galley live start plans/export-queue.md --agent "Codex" --line 18 --json
galley live update <id> --line 24 --json
galley live finish <id> --json
```

The file must exist. Omit `--line` on start to report only the document. Update without a line to keep the
same position. Each report expires two minutes after the last update. Reporting works locally and never opens
another Galley instance.

For new documents, use sentence case and keep proper names and acronyms intact. A parent page could be
`# Payments` in `payments.md`. A child would be `# Payments: Refund policy` in `payments/refund-policy.md`.
The same rules appear in `galley guide` and the writing skill. They leave existing titles and file names alone.

`galley where "Payments: Refund policy" --in ~/docs --json` helps an agent find an existing document or choose a folder
and relative links for a new one. It lists choices when the title is ambiguous. It stays in My docs unless you ask
for your synced personal space with `--mine`. Pass the folder path from **Copy for agent** to `--in` to search just that branch.

When you ask for a local link, the agent runs `galley link ~/docs/plans/export-queue.md --json` and gives you the
`url`. This also works for folders and local IDs. Galley reuses the running app for that folder or an open parent.
If no app is open, the command tells you how to start it. If you upgraded while Galley was running, save your drafts
and restart it once. Earlier versions can't tell agents which folder is open.

Agents can also run Galley. Add `--json` to a command such as `new`, `check`, `list`, `history`, `survey`, `publish` or `push`
for output a program can read:

```sh
galley list --json                                   # every doc, and whether it is published
galley check plans/export-queue.md --json            # what would not survive, with line numbers
galley publish plans/export-queue.md --space ENG --json
```

Failures carry a fixed code, such as `needs-space` or `edited-in-confluence`, and `galley guide` tells the agent what to
do about each one. The guide also tells agents to publish only when you ask.

## Writing docs

GitHub Markdown works as you expect: headings, lists, tables, code, links and pictures. A few additions become
Confluence blocks. Table columns get widths that follow their text:

| Write | Get |
|---|---|
| `> [!NOTE]` `[!TIP]` `[!IMPORTANT]` `[!WARNING]` `[!CAUTION]` | A panel |
| `> [!DECISION]` | A decision |
| `- [ ] task` | An action item |
| `{status:green:Done}` | A status lozenge |
| `{date:2026-01-31}` | A date |
| `<details><summary>Title</summary>` | An expand |
| `{toc}` `{children}` | A table of contents, a list of child pages |
| `{kept:jira macro}` | A part only the Confluence page has. Imports write it. Move it or delete it, but don't reword it |
| `{columns}` … `{column}` … `{/columns}` | Two or three columns |
| A `mermaid` code block | A diagram, copied as a picture |

## Templates

Templates make pages of one kind look the same, whoever or whichever model writes them.

- **One page:** overview, how it works, guide, reference, runbook, plan, technical spec, decision record, incident review and
  meeting notes.
- **A page with pages under it:** `system` makes an overview with how it works, a guide, a reference and a runbook. `project`
  makes an overview with a plan, a spec and the first decision.

```sh
galley new payments.md --template system --title "Payments"
```

Each section says what to write there. `galley check` names every instruction that is still on the page, so a half-filled
template doesn't get published by accident.

## Commands

| Command | What it does |
|---|---|
| `galley [folder]` | Open a folder of docs |
| `galley init [folder]` | Set up a new or existing folder for agents |
| `galley where "Title" --in docs` | Find the document or suggest where to write it |
| `galley link <file-or-folder>` | Get the local Galley link from the running app |
| `galley live start <file> --agent <name> [--line N]` | Report where an agent is working |
| `galley live update <id> [--line N]` | Renew the report or change its line |
| `galley live finish <id>` | End the report |
| `galley skills` | Install the agent skills for every project |
| `galley new plan.md --template plan` | Create a doc from a template. `system` and `project` also make the pages under it |
| `galley check plan.md` | List what will not survive a paste, with line numbers |
| `galley copy plan.md` | Copy a doc for Confluence from the terminal (macOS and Linux) |
| `galley export [folder]` | Save the docs in a folder with their pictures, as a ZIP file or a new folder with `--out` |
| `galley draw plan.md` | Draw the doc's diagrams as SVG pictures. `--icons` lists the icons |
| `galley connect` | Connect your Confluence account. Each site keeps its own |
| `galley disconnect <site>` | Disconnect a site and delete its token |
| `galley publish plan.md --space ENG` | Create the page, or update it. Diagrams need the app |
| `galley list` | List docs, and which are Confluence pages |
| `galley history plan.md` | List the versions of a doc. `--since` says what changed after one, `--restore` puts one back |
| `galley move old.md new.md` | Move a doc and its children. Moving into the personal copy clears source links |
| `galley import <link>` | Copy a page, folder or space. Repeat to refresh. `--mine` copies your personal space |
| `galley sync [folder]` | Bring in changes across your whole personal space. Sends nothing |
| `galley bulk-sync [folder]` | Refresh and review changes in a personal space or folder. Use `--apply` after review |
| `galley survey [folder]` | List what needs work before a cleanup |
| `galley diagrams <file>` | Read draw.io diagrams, and compare a redrawn one with `--against` |
| `galley replace plan.md` | Review creating a new page under your account in place of the old one |
| `galley push [folder]` | Preview changes. Covers the whole personal space from inside its copy. Apply with `--apply` |
| `galley guide` | Print the writing guide |
| `galley update` | Install the newest version from GitHub |

## Privacy and security

- Galley runs locally and has no hosted document store or telemetry. The browser opens through a private launcher.
  Keep that file private. Links from **Copy local link** work only in an authorized browser on this computer.
- **Check the folder before sharing it.** Imported pages and attachments are ordinary files. Git, a backup service
  or an agent with access to the folder can read them. Keep private imports outside public repositories.
- History and deleted files live under `.galley/`. Galley writes Git ignore rules for these copies. Files already
  tracked by Git stay tracked. The browser can also hold unsaved drafts.
- Galley keeps settings, page links and original Confluence blocks under `~/.config/galley` (or
  `$XDG_CONFIG_HOME/galley`). The API token comes from the macOS Keychain or your environment.
- Connecting, checking a live page, importing, syncing and publishing contact Atlassian. A synced personal space
  checks for changes while Galley is open. Turn syncing off to stop those checks.
- `galley update` contacts GitHub and npm. Galley never looks for updates by itself.

An agent allowed to run commands under your account may be able to publish using your credentials. Tell it to
leave changes local for review. See [SECURITY.md](SECURITY.md) for details and private vulnerability reporting.

## Dependencies

Galley installs eight direct runtime dependencies. The release also includes a bundled copy of Atlassian’s document schema.

| Package | Used for | License |
|---|---|---|
| [`@atlaskit/adf-schema`](https://www.npmjs.com/package/@atlaskit/adf-schema) | Atlassian's own definition of a Confluence page | Apache-2.0 |
| [`prosemirror-model`](https://www.npmjs.com/package/prosemirror-model) | Fits a doc to that definition | MIT |
| [`jsdom`](https://www.npmjs.com/package/jsdom) | Reads HTML outside a browser, when publishing | MIT |
| [`mdast-util-from-markdown`](https://www.npmjs.com/package/mdast-util-from-markdown), [`mdast-util-gfm`](https://www.npmjs.com/package/mdast-util-gfm), [`mdast-util-to-string`](https://www.npmjs.com/package/mdast-util-to-string), [`micromark-extension-gfm`](https://www.npmjs.com/package/micromark-extension-gfm) | Read GitHub Markdown | MIT |
| [`yaml`](https://www.npmjs.com/package/yaml) | Reads the settings at the top of a doc | ISC |
| [`chokidar`](https://www.npmjs.com/package/chokidar) | Notices when a file changes | MIT |

The app is built with [React](https://react.dev), [CodeMirror](https://codemirror.net), [Mermaid](https://mermaid.js.org),
[Lucide](https://lucide.dev) icons and the [Geist](https://vercel.com/font) fonts. They are bundled, so the app itself
loads nothing from the internet. The writing checks in `galley-write` draw on
[humanizer](https://github.com/blader/humanizer) by Siqi Chen (MIT). See [NOTICE](NOTICE) for credits and bundled licenses. Exact versions are in `pnpm-lock.yaml`.

## Limits

- **This is an early version.** Pasting was checked in Atlassian's live editor. Publishing, importing
  and pushing are tested against a stand-in for Confluence's API, and were tried on one real site. Start with a test page.
- It supports Confluence Cloud. Your company can turn API tokens off.
- Copying for Google Docs and Word keeps plain formatting only, and has had less testing.
- Links between your docs are pasted as plain text. Publishing keeps them.
- Move docs in the app or with `galley move` to keep their links working. After a file move outside Galley, sync repairs
  broken links when it can match the unchanged document to one missing page. Review ambiguous moves yourself.
- draw.io reading was tested on made-up files, not yet on many real ones. Compare redrawn diagrams yourself too.
- Publish diagrams from the app so Galley can render the pictures for Confluence.

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) shows where things are and how to run the
tests, and [docs/design.md](docs/design.md) explains how Galley is built and why.

## License

[Apache 2.0](LICENSE). If you reuse the code, keep the credit in [NOTICE](NOTICE). The app follows Vercel's Geist design
system and bundles the Geist fonts. Galley is not affiliated with Atlassian or Vercel.
