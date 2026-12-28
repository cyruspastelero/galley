# Working on Galley

A local app for Markdown docs that agents write and people publish to Confluence. `README.md` says what it does,
`docs/design.md` how, and `CONTRIBUTING.md` where things are. This file is for agents changing the code. Agents writing
docs with Galley want `galley guide` instead.

## Commands

```sh
pnpm install
pnpm typecheck
pnpm test                          # everything
pnpm vitest run test/import.test.ts   # one file
pnpm build
pnpm start                         # opens examples/handbook
```

Run `pnpm typecheck` and `pnpm test` before you call something done.

## Rules

- Write the failing test first. Tests are named after what a person would notice.
- No test contacts Confluence. Use `test/fake-confluence.ts`, which follows Atlassian's OpenAPI files, and extend it when
  you need another call.
- Never run `galley connect` or `galley publish` against a real site unless the person you work for names the page or space.
- `src/core` has no file or network access.
- Any HTML goes through `escapeHtml`. Any path goes through `DocStore`, which keeps it inside the folder.
- The API token goes to Atlassian hosts only: never into logs, errors, command arguments or the browser.
- Losing somebody's text is the worst bug here. When a save or publish could, stop and say so.
- `jsdom`, `prosemirror-model` and `@atlaskit/adf-schema` are pinned, because they must share one copy of
  prosemirror-model.
