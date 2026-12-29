/** One page. `_Write: …_` tells the writer what belongs there, and `galley check` finds the ones that are left. */
export interface PageSource {
  id: string;
  name: string;
  description: string;
  body: string;
}

/** A page with pages under it. Each one uses the body of a page above, so a set never looks different from a single page. */
export interface SetSource {
  id: string;
  name: string;
  description: string;
  top: string;
  /** Titles get the name of the set in front, because two pages in a space cannot have the same one. */
  under: { file: string; title: string; page: string }[];
}

export const PAGES: PageSource[] = [
  { id: "blank", name: "Blank", description: "A title and nothing else", body: "" },
  {
    id: "overview",
    name: "Overview",
    description: "The page above others: what this is, who has it and where to look",
    body: `_Write: in two sentences, what this is and who uses it._

| Ask | Where it lives | Updated |
|---|---|---|
| _Write: the person or team._ | _Write: the code, board or tool._ | {date:{{today}}} |

## Where to look

{children}

## Good to know

_Write: the two or three facts people ask about most._

## Open questions

- [ ] _Write: the question, and who can answer it._
`,
  },
  {
    id: "plan",
    name: "Plan",
    description: "Goal, steps, risks and what done looks like",
    body: `{status:yellow:Draft} Updated {date:{{today}}}

## Goal

_Write: what changes, for whom, and why now._

## Out of scope

- _Write: what a reader could expect here and won't get._

## Steps

| Step | Owner | State |
|---|---|---|
| _Write: the first step._ |  | {status:neutral:To do} |

## Risks

> [!WARNING]
> _Write: what could go wrong, and how we would notice._

## Done when

- [ ] _Write: something anybody can check._
`,
  },
  {
    id: "decision",
    name: "Decision record",
    description: "One choice, the options and the reason",
    body: `{status:yellow:Proposed} {date:{{today}}}

> [!DECISION]
> _Write: the choice, in one sentence._

## Context

_Write: what forced a choice._

## Options

| Option | For | Against |
|---|---|---|
| _Write: the first option._ |  |  |

## Consequences

_Write: what gets easier, and what gets harder._
`,
  },
  {
    id: "spec",
    name: "Technical spec",
    description: "Something to build: problem, design, rollout and open questions",
    body: `{status:yellow:Draft} Updated {date:{{today}}}

## Problem

_Write: what doesn't work today, for whom, with a number._

## Design

_Write: the idea in a few sentences, then a diagram of the parts._

## What else we looked at

_Write: the other options, and why not._

## Rollout

1. _Write: the first step, and how to go back._

## Open questions

- [ ] _Write: the question, and who can answer it._
`,
  },
  {
    id: "technical",
    name: "How it works",
    description: "Something that exists: its parts, the main flow and what happens when it fails",
    body: `_Write: in two sentences, what this does and what it depends on._

## The parts

_Write: what the diagram shows, in one sentence._

_Write: the diagram, in a mermaid block. See the galley-diagram skill._

| Part | What it does | Where it lives |
|---|---|---|
| _Write: the first part._ |  |  |

## What happens, step by step

1. _Write: what starts it._

## When something fails

| What fails | What people notice | What the system does |
|---|---|---|
| _Write: the most common failure._ |  |  |

## Limits

- _Write: a number people run into, with its unit._

## Open questions

- [ ] _Write: the question, and who can answer it._
`,
  },
  {
    id: "guide",
    name: "Guide",
    description: "How to do one task, from start to finish",
    body: `_Write: what you have at the end, and how long it takes._

## Before you start

- _Write: the access, tools or information you need._

## Steps

1. _Write: one action, and what you see when it worked._

## If it doesn't work

| What you see | What to do |
|---|---|
| _Write: the message or symptom._ |  |

## Open questions

- [ ] _Write: the question, and who can answer it._
`,
  },
  {
    id: "reference",
    name: "Reference",
    description: "Facts to look up: settings, fields, endpoints or commands",
    body: `_Write: what is listed here, and which version it is for._

## _Write: the first group, such as settings or endpoints._

| Name | What it is | Value |
|---|---|---|
| _Write: the first one._ |  |  |

## Example

_Write: one complete example that works when copied, in a code block._

## Open questions

- [ ] _Write: the question, and who can answer it._
`,
  },
  {
    id: "runbook",
    name: "Runbook",
    description: "What to check and run when something breaks",
    body: `> [!CAUTION]
> _Write: when to stop, and who to call._

## Symptoms

- _Write: the alert, or what people report._

## Check first

_Write: the command to run in a code block, and what a healthy answer looks like._

## Fix

1. _Write: one action, and how to see that it worked._

## Roll back

1. _Write: how to undo the fix._

## Open questions

- [ ] _Write: the question, and who can answer it._
`,
  },
  {
    id: "incident",
    name: "Incident review",
    description: "What happened, why, and what changes so it doesn't happen again",
    body: `{status:yellow:Draft} {date:{{today}}}

_Write: what broke, for whom, from when to when._

## What happened

| Time | Event |
|---|---|
| _Write: time with its time zone._ |  |

## Why it happened

_Write: the causes. Describe systems and decisions, and don't blame a person._

## What helped, and what didn't

- _Write: what made it shorter or longer._

## What changes

- [ ] _Write: one action, with an owner and a date._
`,
  },
  {
    id: "notes",
    name: "Meeting notes",
    description: "Decisions and actions from one meeting",
    body: `{date:{{today}}}

## Decisions

> [!DECISION]
> _Write: what was decided._

## Actions

- [ ] _Write: one action, with an owner and a date._

## Notes

- _Write: what somebody who wasn't there needs to know._
`,
  },
];

export const SETS: SetSource[] = [
  {
    id: "project",
    name: "Project",
    description: "An overview, with a plan, a spec and the decisions under it",
    top: "overview",
    under: [
      { file: "plan", title: "plan", page: "plan" },
      { file: "spec", title: "technical spec", page: "spec" },
      { file: "first-decision", title: "first decision", page: "decision" },
    ],
  },
  {
    id: "system",
    name: "System documentation",
    description: "An overview, with how it works, a guide, a reference and a runbook under it",
    top: "overview",
    under: [
      { file: "how-it-works", title: "how it works", page: "technical" },
      { file: "guide", title: "guide", page: "guide" },
      { file: "reference", title: "reference", page: "reference" },
      { file: "runbook", title: "runbook", page: "runbook" },
    ],
  },
];
