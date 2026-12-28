# Galley

Your coding agent writes the plan. You read it, fix it, and turn it into a Confluence page with the formatting intact.

Galley is a local app for a folder of Markdown files. There is no account and no sync, and your documents never leave
your machine until you copy or publish them.

![Galley showing a plan, with bars marking the blocks an agent just changed](docs/images/reader.png)

## What it does

- **Any agent can write to it.** A doc is a Markdown file in a folder. Claude Code, Codex, Cursor or a shell script can
  create one, and it appears in the open app at once.
- **You see what changed.** When an agent edits a doc, Galley marks the changed blocks with a bar in the margin. Press
  <kbd>n</kbd> to step through them.
- **It publishes to Confluence as you.** Galley calls Confluence's own API with your token, so you are the page's
  author. Publishing again updates the same page.
- **It also pastes as real Confluence blocks.** Panels, statuses, dates, expands, decisions, action items, tables and code
  arrive as the native thing, not a lookalike.
- **Pictures and diagrams are handled.** Publishing uploads them. Pasting can't carry them, so each one leaves a
  numbered marker and gets its own copy button.
- **Your edit and the agent's edit don't collide.** If the file changed while you were typing, Galley asks which to keep.

This page is one paste from Galley into Atlassian's editor:

![The same plan in Atlassian's editor, with native panels, statuses, tasks and a table](docs/images/confluence.png)

## Start

You need Node 22 or newer and pnpm.

```sh
git clone https://github.com/cyruspastelero/galley.git
cd galley
pnpm install
pnpm build
pnpm start          # opens the sample handbook
```

To use it with your own docs, put the `galley` command on your PATH:

```sh
npm link
galley init ~/docs  # creates the folder and an AGENTS.md that teaches agents the format
galley ~/docs
```

Then tell your agent: *Read ~/docs/AGENTS.md, then write the migration plan there.*

## Publishing to Confluence

1. Create an API token in your [Atlassian account settings](https://id.atlassian.com/manage-profile/security/api-tokens).
2. Press **Publish** in the app and connect, or run `galley connect`. On macOS the token is saved in your Keychain.
   Elsewhere, set `GALLEY_CONFLUENCE_SITE`, `GALLEY_CONFLUENCE_EMAIL` and `GALLEY_CONFLUENCE_TOKEN`.
3. Choose the space and parent page. Galley remembers them for next time.

Folders mirror the page tree: `payments.md` is the parent page of everything in `payments/`. Links between docs become
real links once both are published. If somebody edits the page in Confluence, Galley stops and asks before replacing it.

For a token limited to scopes, allow: `read:confluence-user`, `read:space:confluence`, `read:page:confluence`,
`write:page:confluence`, `read:attachment:confluence` and `write:confluence-file`. Importing also needs
`read:hierarchical-content:confluence` and `readonly:content.attachment:confluence`.

## Bringing in existing pages

```sh
galley import https://acme.atlassian.net/wiki/spaces/ENG/pages/123/Payments --into ~/docs
```

This saves the page and everything under it as Markdown, in folders that match the page tree, with its pictures. Give it
a space address to bring in the space's home page and everything under that. Run it again to refresh: docs you haven't
edited are updated. Docs you have edited are left alone, and so are docs written here that hold more than their page can,
such as diagram source.

Markdown can't hold everything Confluence can. Macros, columns, mentions and inline comments are the common losses. Galley
converts each doc back and compares it with the page, tells you what is missing, and won't replace that page until you
confirm. Column widths and table layout aren't counted, and publishing resets them.

## Working with agents

`galley init` writes an `AGENTS.md`, and a `CLAUDE.md` that points to it, so most coding agents learn the format when they
open the folder. An agent writes files directly. It needs no plugin or server, and Galley doesn't have to be running.

Add `--json` to `new`, `check`, `list`, `import` or `publish` for output a program can read. Failures carry a fixed code,
such as `needs-space` or `edited-in-confluence`. `galley guide` explains what to do about each one.

## Writing

GitHub Markdown works as you expect. These become Confluence blocks:

| Write | Get |
|---|---|
| `> [!NOTE]` `[!TIP]` `[!IMPORTANT]` `[!WARNING]` `[!CAUTION]` | A panel |
| `> [!DECISION]` | A decision |
| `- [ ] task` | An action item |
| `{status:green:Done}` | A status lozenge |
| `{date:2026-01-31}` | A date |
| `<details><summary>Title</summary>` | An expand |
| A `mermaid` code block | A diagram, copied as a picture |

## Commands

| Command | What it does |
|---|---|
| `galley [folder]` | Open a folder of docs |
| `galley init [folder]` | Create a docs folder with instructions for agents |
| `galley new plan.md --template plan` | Create a doc from a template |
| `galley check plan.md` | List what will not survive a paste, with line numbers |
| `galley copy plan.md` | Copy a doc for Confluence from the terminal (macOS and Linux) |
| `galley connect` | Connect your Confluence account |
| `galley publish plan.md --space ENG` | Create the page, or update it. Diagrams need the app |
| `galley list` | List docs, and which are Confluence pages |
| `galley import <page link>` | Save a page and the pages under it as docs |
| `galley guide` | Print the writing guide |

## Good to know

- Copying works for Confluence Cloud's current editor, and for Google Docs and Word with plain formatting. The Google
  Docs and Word output has had less testing.
- Links between your docs are pasted as plain text, because they only mean something in your folder.
- Rename docs inside Galley. Moving a published file any other way makes Galley forget which page it was.
- Publishing works with Confluence Cloud only, and your company can turn API tokens off.
- Deleting a doc moves it to `.galley/trash` in the same folder.
- Open Galley with the link it prints. The address without its key shows no docs in a browser that never used the link.
- Galley answers only on localhost. [SECURITY.md](SECURITY.md) lists what it protects against and what it doesn't.

[How it is designed](docs/design.md) · [Contributing](CONTRIBUTING.md)

## License

Apache 2.0. If you reuse the code, keep the credit in [NOTICE](NOTICE). Galley is not affiliated with Atlassian.
