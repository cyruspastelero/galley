/** What an agent needs to know. Written by `galley init`, printed by `galley guide`. */
export const guide = `# Writing docs in this folder

This folder is open in Galley. Write a Markdown file here and it appears in the app at once. The reader checks it,
then pastes it into Confluence, where the blocks below become native Confluence blocks.

## Rules

- One topic per file, in kebab-case, ending in \`.md\`. Group related files in folders: \`payments/refund-plan.md\`.
- Start with one \`# Title\`. Confluence takes it as the page title, so don't repeat it below.
- Edit the existing file when a doc changes. The reader sees which blocks are new.
- Keep pictures next to the doc and link them with a relative path.
- Don't touch \`.galley/\`. Don't write raw HTML, except the tags listed here.

## Blocks

| Write | Becomes |
|---|---|
| \`> [!NOTE]\`, \`[!TIP]\`, \`[!IMPORTANT]\`, \`[!WARNING]\`, \`[!CAUTION]\` | Panel: info, success, note, warning, error |
| \`> [!DECISION]\` | Decision |
| \`- [ ] task\`, \`- [x] task\` | Action item |
| \`{status:green:Done}\` | Status. Colours: neutral, purple, blue, red, yellow, green |
| \`{date:2026-01-31}\` | Date |
| \`<details><summary>Title</summary>\`, blank line, content, blank line, \`</details>\` | Expand |
| A fenced block marked \`mermaid\` | Diagram |
| \`<kbd>\`, \`<sub>\`, \`<sup>\`, \`<u>\`, \`<br>\` | The same |

A panel puts its text on the lines after the label:

\`\`\`markdown
> [!WARNING]
> Run this on staging first.
\`\`\`

## Check your work

Run \`galley check path/to/doc.md\`. It lists anything that will not survive the paste, with line numbers.

## Pages

Folders mirror the Confluence page tree. \`payments.md\` is the parent page of everything in \`payments/\`.

Publish only when the reader asks for it: \`galley publish path/to/doc.md --space KEY\` creates the page, or updates it
if it exists. If the command says the page was edited in Confluence, stop and tell the reader. Use \`--overwrite\` only
when they say so.
`;
