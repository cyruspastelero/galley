import type { Template } from "./types.js";

interface TemplateSource extends Template {
  body: string;
}

const SOURCES: TemplateSource[] = [
  { id: "blank", name: "Blank", description: "A title and nothing else", body: "" },
  {
    id: "plan",
    name: "Plan",
    description: "Goal, steps, risks and what done looks like",
    body: `{status:yellow:Draft} Updated {date:{{today}}}

## Goal

What changes, for whom, and why now.

## Out of scope

-

## Steps

| Step | Owner | State |
|---|---|---|
|  |  | {status:neutral:To do} |

## Risks

> [!WARNING]
> What could go wrong, and how we would notice.

## Done when

- [ ]
`,
  },
  {
    id: "decision",
    name: "Decision record",
    description: "One choice, the options and the reason",
    body: `{status:yellow:Proposed} {date:{{today}}}

> [!DECISION]
> One sentence that states the choice.

## Context

What forced a choice.

## Options

| Option | For | Against |
|---|---|---|
|  |  |  |

## Consequences

What gets easier, and what gets harder.
`,
  },
  {
    id: "spec",
    name: "Technical spec",
    description: "Problem, design, rollout and open questions",
    body: `{status:yellow:Draft} Updated {date:{{today}}}

## Problem

## Design

\`\`\`mermaid
flowchart LR
  A[Client] --> B[Service] --> C[(Database)]
\`\`\`

## Rollout

1.

## Open questions

- [ ]
`,
  },
  {
    id: "runbook",
    name: "Runbook",
    description: "What to check and run when something breaks",
    body: `> [!CAUTION]
> When to stop and call someone.

## Symptoms

-

## Check first

\`\`\`sh

\`\`\`

## Fix

1.

## Roll back

1.
`,
  },
  {
    id: "notes",
    name: "Meeting notes",
    description: "Decisions and actions from one meeting",
    body: `{date:{{today}}}

## Decisions

> [!DECISION]
> 

## Actions

- [ ]

## Notes

-
`,
  },
];

export const templates: Template[] = SOURCES.map(({ id, name, description }) => ({ id, name, description }));

/** Null when no template has that id. */
export function fillTemplate(id: string, title: string, today: string): string | null {
  const source = SOURCES.find((template) => template.id === id);
  if (!source) return null;
  const body = source.body.replaceAll("{{today}}", today);
  return `# ${title.replace(/\s+/g, " ").trim()}\n${body ? `\n${body}` : ""}`;
}

export function titleFromPath(path: string): string {
  const name = (path.split("/").pop() ?? path).replace(/\.md$/i, "").replace(/[-_]+/g, " ").trim();
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function todayIso(): string {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
}
