# Contributing

You need Node 22 or newer and pnpm.

```sh
pnpm install
pnpm build
pnpm start        # opens the sample handbook
pnpm test
pnpm typecheck
```

To work on the interface, keep `pnpm start --no-open` running and start `pnpm dev:web` beside it. Copy everything from
`/?open#key=` onwards in the link Galley prints, and add it to the address Vite prints.

## Where things are

| Folder | What it does |
|---|---|
| `src/core` | Markdown in, HTML out. No file or network access |
| `src/core/dialects` | How each paste target spells a block. Start here for a new target |
| `src/confluence` | Everything that talks to Confluence, both ways |
| `src/server` | The localhost server and everything that touches files |
| `src/cli` | The `galley` command |
| `skills` | Skills for agents, installed by `galley init` and `galley skills` |
| `web` | The interface |

## Changing what Confluence receives

`test/confluence.test.ts` parses the output with `@atlaskit/adf-schema`, the schema behind Atlassian's editor. Add a case
there first. Then paste the result into a real page, because the editor applies paste rules on top of the schema.
