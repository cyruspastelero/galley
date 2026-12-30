# Contributing

Use pnpm and Node 22.22.2 or later in the 22 line, 24.15.0 or later in the 24 line, or 26 and up.

```sh
pnpm install
pnpm build
pnpm start        # opens the sample handbook
pnpm test
pnpm typecheck
```

For interface changes, run `pnpm dev:web` and open `/?mock` on the address Vite prints. This uses sample docs in memory.
To try the built app with the sample handbook, run `pnpm build` and then `pnpm start`. Keep the private launcher on your computer.

## Where things are

| Folder | What it does |
|---|---|
| `src/core` | Markdown in, HTML out. No file or network access |
| `src/core/dialects` | How each paste target spells a block. Start here for a new target |
| `src/sketch` | Draws Mermaid diagrams by hand. No file or network access, so the app and the command share it |
| `src/confluence` | Everything that talks to Confluence, both ways |
| `src/server` | The localhost server and everything that touches files |
| `src/cli` | The `galley` command |
| `skills` | Skills for agents, installed by `galley init` and `galley skills` |
| `web` | The interface |

## Adding an icon or a shape

Put the icon in `assets/sketch/icons/<name>.svg` and give it a group and a use in `index.json` there. Shapes and lines are listed
in `src/sketch/catalogue.ts`. Then run `pnpm assets`, which rebuilds `docs/diagrams.md`, its pictures and the list for agents.

## Changing what Confluence receives

`test/confluence.test.ts` parses the output with `@atlaskit/adf-schema`, the schema behind Atlassian's editor. Add a case
there first. Then paste the result into a real page, because the editor applies paste rules on top of the schema.
