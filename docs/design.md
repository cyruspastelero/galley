# Galley design

A galley proof is the copy you check before it goes to print. Galley is that step for docs: agents write
Markdown on your machine, you read and fix it, then paste it into Confluence with its formatting intact.

## Goals

- Docs are plain Markdown files in a folder you choose. An agent needs no API, plugin or account to write one.
- A file written by an agent shows up in the open app at once, with the changed blocks marked.
- "Copy for Confluence" produces real Confluence blocks: panels, statuses, expands, tasks, decisions, tables.
- Whatever cannot survive a paste is listed before you paste, not discovered afterwards.
- A doc can become a Confluence page directly, created by the reader's own account.
- Folders mirror the Confluence page tree, so the library already looks like the space it will become.
- Everything stays on the machine until the reader copies or publishes. No Galley account, no telemetry.

## Not goals

Two-way sync, multi-user editing, a WYSIWYG editor, a database, or hosting.

## Approaches considered

1. **Markdown files, with copy and direct publishing (chosen).** Files are the interface, so every agent already
   knows how to use it. Copying needs no setup. Publishing calls Confluence's REST API with the reader's own token.
2. **Publishing through an MCP server.** Slower, spends tokens re-sending the whole document, and puts another app
   between the reader and their page.
3. **Rich-text editor with its own format.** Nicer typing, but agents could no longer just write a file.

## Syntax

Standard GitHub Markdown, plus a few tokens in braces. All of it stays readable as plain text.

| Markdown | In Confluence |
|---|---|
| `> [!NOTE]` | Info panel |
| `> [!TIP]` | Success panel |
| `> [!IMPORTANT]` | Note panel |
| `> [!WARNING]` | Warning panel |
| `> [!CAUTION]` | Error panel |
| `> [!DECISION]` | Decision |
| `- [ ]` / `- [x]` | Action items |
| `<details><summary>Title</summary>` | Expand |
| `{status:yellow:In review}` | Status lozenge (`neutral`, `purple`, `blue`, `red`, `yellow`, `green`) |
| `{date:2026-12-28}` | Date |
| `{toc}`, `{children}` | Table of contents, list of child pages. Confluence fills them in |
| `{kept:jira macro}` | A part of an imported page that Markdown cannot show. It goes back as it was |
| `{columns}`, `{column}`, `{/columns}` | Two or three columns, at the top level of a page |
| ` ```mermaid ` | Numbered marker, plus the diagram as a PNG to copy |
| `![alt](picture.png)` | Numbered marker, plus the picture to copy |

Other raw HTML is shown as text, never run.

## HTTP contract

The server listens on 127.0.0.1 only. Errors are `{ "error": string }` with a fitting status.
Every call under `/api` must send the key from the private launcher in the header `x-galley`, or the answer is 401. `/api/events` and
`/files/…` take it as `?key=` instead, because a browser cannot add a header to those. Paths are relative to the docs folder, with `/`.
The editor sends the original, URL-encoded root in `x-galley-root`. A mismatch returns 409 `wrong-root` before any write.

| Call | Result |
|---|---|
| `GET /api/state` | `{ name, root, workspace, version, templates: [{ id, name, description, pages }] }` |
| `GET /api/tree` | `{ docs: DocSummary[] }`, flat; folders are derived from the paths |
| `GET /api/doc?path=` | `Doc` |
| `POST /api/doc` `{ path, template? }` | 201 `Doc`; 409 if it exists |
| `PUT /api/doc` `{ path, markdown, baseHash }` | `Doc`; 409 `{ error, current: Doc }` if the file changed since `baseHash` |
| `POST /api/rename` `{ from, to }` | `Doc`. Takes the docs in the folder of the same name along, and fixes links |
| `POST /api/trash` `{ path }` | `{ trashedTo }`; moved to `.galley/trash`, never deleted |
| `GET /api/search?q=` | `{ results: [{ path, title, matches: [{ line, text }] }] }` |
| `GET /api/copy?path=&target=` | `CopyResult`; target is `confluence`, `google` or `markdown` |
| `GET /api/export?folder=` | A ZIP file of the Markdown in a folder, the page above it and the files the docs use. `x-galley-left-out` counts files that were not found, or that are not pictures and outside the folder |
| `POST /api/export` `{ folder }` | `{ path, docs, files, leftOut }`. The same as plain files, in a new folder in Downloads |
| `GET /api/history?path=` | `{ versions: [{ id, time, by, what, size }] }`, newest first. Also for a doc that is gone |
| `GET /api/history/version?path=&id=` | `{ version, doc: Doc, before: Block[] \| null }`. `before` is the version before it, to show what changed |
| `POST /api/history/restore` `{ path, id, baseHash }` | `Doc`; 409 `{ error, current: Doc }` if the file changed since `baseHash` |
| `GET /api/icons?doc=` | `{ icons: [{ name, source }] }`: the SVG files in `assets/icons` beside the doc and in each folder above it, as they are. The nearest one wins. The app reads them as hostile |
| `GET /files/<path>` | A picture from the docs folder |
| `GET /api/events` | Server-sent events, each `data: { type: "added" \| "changed" \| "removed", path }`. `{ type: "history", message }` says once that old versions cannot be kept |

Types are in `src/core/types.ts`.

Search matches literal text across titles, paths and full Markdown lines. The server ranks exact titles first,
followed by title prefixes, other title matches, content and path-only hits. It returns up to 50 documents with
five snippets each at most. Each snippet keeps its one-based source line and up to 200 characters of context.
The browser uses the source line for a one-time jump. The local link stays valid when the text changes.

### Personal space

| Call | Result |
|---|---|
| `GET /api/mirror` | `{ mirror }`. Null before setup. Includes the space, folder and page IDs, conflicts and pending changes |
| `POST /api/mirror/start` `{ site? }` | Copies the connected user's personal space. Returns `{ mirror }` |
| `POST /api/mirror/sync` `{}` | Refreshes the local copy. Returns `{ mirror }` |
| `POST /api/mirror/resolve` `{ path }` | Takes Confluence's side of a conflict. The local text goes to the trash of the copy first, and so does the doc when its page is gone. Returns `{ mirror }` |
| `POST /api/mirror/put-back` `{ path }` | For a conflict with `isGone`: makes the doc a new one again. Sends nothing; the page comes from the next approved plan. Returns `{ mirror }` |
| `POST /api/mirror/add` `{ path, under, underId? }` | Moves a local doc and its children under a folder, page or the space root (`null`). Checks the selected path and ID again while locked. Returns `{ path }` |
| `POST /api/mirror/bulk/plan` `{ folder }` | Refreshes the selection and returns a review plan. Sends no writes to Confluence |
| `POST /api/mirror/bulk` `{ folder, approval, pictures }` | Checks the account, space, selection and changes against the approval. Returns `{ done, failed }` |

Bulk sync needs a folder path including the mirror prefix, or an explicit `null` for the whole personal space.
A folder includes its parent document and its contents. Add and review uses the moved document's path without the
`.md` suffix to include its children. A move across the selected boundary needs a wider review.
Before creating or moving a page, Galley checks the destination again. For a [Confluence folder](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-folder/#api-folders-id-get),
it verifies the folder ID, type, status, space and parent against the reviewed destination.

A page that was deleted in Confluence, or cannot be found, is a conflict with `isGone: true`, whether or not its doc has
edits. Galley never deletes the doc by itself. After `put-back` the entry in `pages.json` keeps the old link as `was`, so
the new page is still built from the original blocks. The plan names what went with the old page, such as inline comments.
A page that was archived or moved to another space takes an unedited doc to the trash, as its page still exists.

During a sync, `/api/events` sends `{ type: "progress", path: "", progress: { phase, completed, total, path } }`.
A total of zero means the count is still unknown. Listing and folder checks report the number of items seen so far.
A new tab receives the current progress. A null progress value clears it.

### Publishing

| Call | Result |
|---|---|
| `GET /api/confluence?path=` | `{ connected: false, sites }` or `{ connected: true, site, personName, sites }`. The account for that doc, or without `path` for the folder. `sites` are all that are connected |
| `POST /api/confluence/connect` `{ site, email, token }` | Same as above. Checks the token before saving it |
| `POST /api/confluence/disconnect` `{ site? }` | `{ connected: false, removed }`. `site` may be left out when only one is connected |
| `GET /api/confluence/spaces?site=` | `{ spaces: [{ id, key, name }] }` |
| `GET /api/confluence/pages?space=<id>&site=` | `{ pages: [{ id, title }] }`, to choose a parent |
| `GET /api/confluence/page?path=` | Local page link, suggested parent and optional verified `source` for a My docs copy |
| `GET /api/confluence/originals?folder=plans%2F` | `{ copies, problems, unchanged }` for one My docs folder. Reads local source records only |
| `GET /api/confluence/compare?path=&mode=update&sourceKey=` | Current and proposed title and text, version, warnings and an approval for this comparison |
| `POST /api/confluence/original` `{ path, baseHash, sourceKey, comparison, pictures, overwrite? }` | Rechecks the reviewed copy, account and page, then updates that original |
| `POST /api/confluence/publish` `{ path, baseHash, site?, spaceId?, parentId?, pictures?, overwrite? }` | `{ url, title, created, isAuthor, personName, notes }` |
| `POST /api/confluence/import` `{ page }` | `{ pages: [{ path, title, result, reason, lost, diagrams? }] }`. `page` is an address, or null for the personal space |
| `GET /api/confluence/push?space=<id>` | `{ approval, steps: [{ action, path, title, url, detail, notes }] }`. Changes nothing |
| `POST /api/confluence/push` `{ approval, pictures, spaceId? }` | `{ done, failed }`; 409 `plan-changed` if the plan is no longer the same. Here `pictures` is keyed by doc path first |
| `GET /api/confluence/replace?path=&changeAuthor=true` | Previews the new copy and what happens to the old page. Omit `changeAuthor` unless explicitly replacing another creator's page |
| `POST /api/confluence/replace` `{ path, approval, pictures, changeAuthor?, anyway? }` | Applies the reviewed single-page replacement. Requires the same author choice as the preview |

`pictures` maps an asset's `index` to a base64 PNG. Send one for every diagram and every SVG; other pictures are read
from the folder. A 409 from publish carries `code`: `needs-space`, `edited-in-confluence` (with `url`; if the reader
agrees, retry with the error's `approval` as `overwrite`; it covers one version of one page), `changed-locally` (the file is not the version in `baseHash`), `busy`
or `wrong-site`. `page-exists` (with `url`) means an unlinked page has the same title: the reader
can agree in the same way. `page-taken` means that page belongs to another doc in the folder, and `overwrite` does not help.

The page body is Atlassian Document Format, made by running the clipboard HTML through `@atlaskit/adf-schema`. Copying
and publishing therefore cannot drift apart. `~/.config/galley/pages.json` remembers which page
each doc became, by file path. It decides which page gets overwritten, so it stays out of the docs folder, where any
agent could change it. Inside a personal copy, Galley can reconnect a moved file when exactly one missing page matches
its unchanged contents. Ambiguous matches need review. Use `galley move` to keep page identities and relative links intact.

### Updating a folder of copies

The browser requests the folder with a trailing slash. A separate parent page beside the directory is outside
this scope. The server checks recorded sources and picture hashes, skips unchanged copies and excludes personal
space mirrors. It reports missing, ambiguous and unfinished copies individually. A Markdown file cannot
designate its own remote target.

The dialog requests `application/x-ndjson` from `GET /api/confluence/originals`. Each progress line gives
the number of copies already checked (`completed`), the total linked copies (`total`) and the current
workspace-relative file (`path`). The last line contains the complete review. Progress goes only to the
requesting tab. Closing it stops the scan between files. Empty folders and plain JSON clients get the
usual single JSON response. The browser rejects an interrupted scan before starting comparisons.

Each changed copy gets its own live comparison. The browser submits selected updates in order using the
same endpoint as **Update original**. It never supplies an overwrite approval or starts a replacement.
A mismatch blocks that page. Stopping waits for the in-flight request and leaves remaining pages untouched.

## Pushing a folder

`src/confluence/push.ts` compares every linked doc with its page and makes a plan. `approval` is a hash of that plan. To
apply it, the server makes the plan again and stops if the hash differs, so nothing happens that the reader didn't see.

Pages are created, then moved, then updated, then deleted, deepest first. The first failure stops the rest, so a delete
never follows a failed update. A push can delete only pages the connected person created in their own personal space.
`ConfluenceClient.trashPage` checks that right before the request. A push keeps a space's home page, pages edited since
the plan, and pages with children this folder doesn't have. Delete means Confluence's own trash.

Only Replace can move another creator's original to the trash. This takes a separate approval for that one page in the
connected person's personal space. Before moving it, Galley verifies the account, the original creator and the replacement
page's creator, and that both pages are still in that personal space. A push never uses this exception.

## Importing

`src/confluence/to-markdown.ts` writes a page body as Markdown. `src/confluence/import.ts` then runs that Markdown through
the publishing path and compares each block with the page (`compare.ts`). Any difference that isn't only looks is noted as
`lost` for that block. The converter can therefore miss a block type without anyone losing it.

### draw.io

`src/confluence/drawio.ts` finds draw.io macros by any of their settings, because the macro has several forms. It is also what
stops `galley replace`. The source and the preview go into `assets/` with the file id in their names, like pictures, and
`pages.json` remembers which files belong to a page. A page copied before Galley did this is read once more by the next sync.
A missing source is reported and never stops the import.

`src/drawio/` reads a file without touching the disk or the network, and treats it as hostile: 10 MB at most, also unpacked,
20,000 cells and 400,000 elements, attributes and texts, no document type or entities, and labels become plain words in a template that runs nothing. It reports what it
could not read instead of guessing. `mermaid.ts` drafts a flowchart.

`compare.ts` pairs boxes by words, place and id, and then compares everything that was paired: words, symbols, groups, arrow
ends, heads and lines. A wrong pair can only make a difference, never hide one. "The same" needs a pair for everything and
nothing left to check. Only words like "the" may be dropped (`words.ts`). Hidden parts, loose text, loose ends, tables and what
the file leaves unclear give "not fully compared" with the reason, never "the same". `test/drawio-compare.test.ts` changes
random diagrams in one place and expects a difference each time.

`src/confluence/survey.ts` only uses what is on this computer. `diagram-tools.ts` has the names of the other diagram apps it counts;
a macro it does not know stays under `kept-parts`. It lists the pictures of each page without guessing which are diagrams. The date a page changed is known after a sync. With `--authors`
it also asks who is listed on each page, through `authors.ts`: only reads, six pages at a time, with the account of each page's
own site. `pace.ts` makes all of them wait together when Confluence answers 429, as long as `Retry-After` says. It gives up when
that is over ten minutes or after six refusals in a row, and the pages it did not reach are reported.

## Keeping what nobody edited

Every top-level block of a page is remembered as Confluence sent it, next to a hash of each Markdown block it became
(`originals.ts`). The hash is of the parsed block (`src/core/fingerprint.ts`), with links named by the page or picture they
lead to. So lining up a table or moving a doc is not an edit, and replacing a picture file is.

Publishing matches the doc's blocks with the remembered ones (`align.ts`). A block nothing else looks like is found wherever
it went. Blocks that look the same but are not are told apart by their order, and only when every best way to line up the
two versions agrees. If not, that is a loss the reader decides about. Matched blocks go back as they were, the rest is built from
Markdown (`page-body.ts`). A missing block that has something under `lost` gives `would-lose-content`, unless it
was plainly deleted: everything new in the doc is clearly an edit of something else (`losses.ts`). When in doubt Galley asks. A
`{kept:…}` placeholder that stands for nothing asks too, also on a new page (then without `url`). Nothing is only said after
the page was written, when it could be known before. The approval covers the page version and the losses, so an edit that would lose more asks again.

Right before publishing, Galley reads the page. If its version is still the one it knows, it takes the blocks from there,
because Confluence adds ids, and comments may not raise the version.

The blocks are in `~/.config/galley/originals/<hash of the file>.json`, named by the page link. They are written and cleaned
up under the same lock as the links. They stay out of the docs folder, because whoever writes them decides what goes on a page. A missing or
changed file counts as nothing remembered. Then `lost` on the page link still makes Galley ask.

Pictures come from the address Confluence redirects to. It must be an Atlassian host, and the token isn't sent there.

## History of a doc

Several agents can write to one doc, so Galley keeps every version it sees in `.galley/history` (`src/server/history.ts`).
`texts/<sha-256>.md` holds each text once. `docs/<hash of the path>/<version>.json` says when it was there and how it came:
first seen, changed on disk, edited in Galley, written by Galley (from a template, or new links after a move), synced,
restored, moved, trashed or deleted. Which agent wrote to the disk is not known, and never guessed.

- **What it sees.** Every write goes through `DocStore`, which notes the text before and after. The app also notes every doc
  when it opens, and each change the watcher reports. Without the app, every command that reads a doc notes its text, so
  `galley check` after an edit is enough.
- **Agents.** `galley history --since <version>` compares the blocks as they are written (`src/core/since.ts`): `steps` is what
  each later version changed, and `gone` every block that was there since then and no longer is. `--restore` needs `--from`,
  the version the agent saw last, and stops with `changed-meanwhile` when the doc has another text by now.
- **Many writers.** Every file is written once under a new name and never changed, so there is no lock and nobody waits. A text
  is written before the version that names it. One that nothing names is only deleted after an hour.
- **A save never depends on it.** When it can't be written, the save goes on and the reader is told once. Only a restore needs
  it: if the text it replaces can't be kept there, that text goes to `.galley/trash`, and if that fails too, nothing is restored.
- **Where.** The nearest `.galley/history` between the doc and the folder that was opened, or above that if it is the reader's
  own and nobody else can write there. So the app and a command run in a folder inside find the same one. It has a `.gitignore`
  of `*`, and only the reader's account can read it.
- **Hostile folders.** `history-files.ts` checks that each level is a real folder right before it reads, writes or deletes
  something, and deletes only names that Galley gives. What a version says about itself is checked field by field
  (`parseEntry`), and a move is only followed to a place that really is in the same folder, with links followed.

What can still be lost:

- A text that was overwritten before anything looked at it. With the app open that is the instant the watcher waits for a file
  to settle (80 ms). Without it, the time between an agent's edit and its `galley check`, or the next command of anybody that
  reads the doc.
- The older of two changes that were both made while no Galley ran and no command read the doc.
- The link between a doc and its history, when it was moved with `mv`. The old versions are still listed under the old path.
- What the limits below drop, and everything when `.galley` is deleted.
- Text that is not UTF-8, and pictures. Only docs have a history.

What is dropped (`src/server/history-limits.ts`):

- While the reader types, the app saves all the time. One version a minute stays, plus the longest text before a deletion of
  more than half. Only text typed over the reader's own text is thinned, never what somebody else replaced or what changed on disk.
- Once a day, versions older than 90 days go, and then the oldest ones until all texts together are under 200 million
  characters. The newest 20 of each doc always stay, and so does everything from the last 24 hours.
- A version that `galley history` told an agent about is not thinned.

## Safety

- Every account on a computer can reach its localhost ports, so the docs open only for a browser given a link with a key.
  The key is new each run. It is not a cookie, because browsers send those to every port. It sits after the `#`, which
  browsers do not send, and the browser is opened through a private file, because process lists show arguments.
- The CLI takes a lock while it checks for an app serving the requested folder or one above it. Each app records its port,
  process ID, random instance ID and private launcher name under `running/` in Galley's config folder. A keyless `HEAD /`
  confirms the same instance still owns the port. Links to a doc or folder carry a hash of the workspace path so a reused
  port can't open the same filename in a different folder.
- Rejects any request whose `Host` is not localhost (DNS rebinding) or whose `Origin` is another site.
- Resolves symlinks and refuses anything outside the docs folder, hidden files, and pictures that lead to another kind of file.
- Formatting a doc has a time limit. Past it the doc is shown as plain text, and publishing refuses it.
- HTML is built from the parsed tree with every string escaped, so a hostile document cannot run script.
- Each connected site has its own account. A copied space, a linked doc and an import address use the account of their own
  site, and nothing falls back to another one.
- The API token is kept in the macOS Keychain or read from the environment. It is sent only to `*.atlassian.net` and
  Atlassian's API gateway, never follows a redirect, and is never sent to the page in the browser.
- Publishing stops if the page was edited in Confluence since the last time, until the reader says to replace it.
- A replaced page never ends up more open than it was. Before each request that sends something to the new page, moves a page
  under it or deletes the old page, Galley reads again that both pages have the same space and parent, that nobody is kept out
  of the old page or of anything above it, and that the classification is the same (`src/confluence/replace-access.ts`).
  Confluence only tells the limits of one item at a time, so everything above the page is asked for as well.
- There is a window that this cannot close. Confluence has no way to say "only if nothing changed", and these things don't
  change the version of a page. So a limit, a move or a classification that comes between that check and the request right
  after it is noticed one request late: one file, one property, the text or one child page may already be on the new page, or
  the old page in the trash. A file, comment or edit from that same moment goes to the trash with the old page, where it can be
  restored. Two things that somebody does to the new page while it is still empty can be taken back: a move, because Galley
  then puts it beside the old page, and a classification that comes together with the one Galley sends. `test/replace-changes.test.ts` tries a change at every request and allows no more than this.
- Saves carry the hash they were based on, so your edit and an agent's edit never silently overwrite each other.
