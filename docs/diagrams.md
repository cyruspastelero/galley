<!-- Made by `pnpm assets` from src/sketch/catalogue.ts. Do not edit. -->

# Diagrams

Galley draws every `mermaid` block by hand, in one pen. You write plain Mermaid, and this page shows all it can be drawn with.
To see one of your own, run `galley draw plan.md`. For Mermaid's own look, start a diagram with this:

```
---
config:
  look: classic
---
```

## Diagrams to start from

`galley draw --example flow` prints one of these.

### flow

Steps in order, with a decision or two.

![flow](images/diagrams/example-flow.svg)

```
flowchart LR
  accTitle: How a refund request is handled
  request([Refund request]) --> check[sketch:robot Agent checks]
  check --> over{Over $500?}:::key
  over -->|Yes| approve[sketch:person Person approves]
  over -->|No| paid[Paid back automatically]
  approve --> told([Customer told])
  paid --> told
```

### decision-tree

Questions that lead to one of several answers.

![decision-tree](images/diagrams/example-decision-tree.svg)

```
flowchart TD
  accTitle: How to pay a refund
  receipt{Has receipt?}:::key
  receipt -->|Yes| card{Card used?}
  receipt -->|No| order{Order ID?}
  card -->|Yes| toCard[Refund to card]
  card -->|No| cash[Refund in cash]
  order -->|Yes| find[Find the order]
  order -->|No| proof[Ask for proof]
```

### user-flow

Screens, and what a person taps to get from one to the next.

![user-flow](images/diagrams/example-user-flow.svg)

```
flowchart LR
  accTitle: How a person asks for a refund
  orders[sketch:phone-screen Order list] -->|Taps an order| details[sketch:phone-screen Order details]
  details -->|Taps Refund| days{Within 30 days?}
  days -->|Yes| reason[sketch:phone-screen Reason form]:::key
  days -->|No| late[sketch:phone-screen Too late]
```

### journey

Who does what: one lane for each person, team or system.

![journey](images/diagrams/example-journey.svg)

```
swimlane LR
  accTitle: Who does what in a refund
  subgraph Customer
    ask[Requests a refund]
    read[Reads the receipt]
  end
  subgraph Support
    check[Checks the order]
    approve[Approves the refund]
  end
  subgraph System
    refund[Refunds $8]:::key
    email[Emails a receipt]
  end
  ask --> check --> approve --> refund --> email --> read
```

### architecture

The parts of a system, grouped, and what talks to what.

![architecture](images/diagrams/example-architecture.svg)

```
flowchart LR
  accTitle: The parts of the refund service
  subgraph clients [Clients]
    browser[sketch:browser Browser]
    phone[sketch:phone Phone]
  end
  subgraph service [Refund service]
    api[sketch:server API] --> database[(Database)]
    api -.->|Jobs| worker[Worker]:::key
  end
  clients -->|Asks| api
  worker --> payments@{ shape: cloud, label: "Payment service" }
```

### sequence

Messages between a few parts, in the order they are sent.

![sequence](images/diagrams/example-sequence.svg)

```
sequenceDiagram
  accTitle: How an approved refund is paid
  participant B as Browser
  participant A as API
  participant P as Payment service
  B->>+A: Approve refund
  Note right of B: Use the original card.
  A->>+P: Refund $8
  alt success
    P-->>A: Transaction ID
    A-->>B: Receipt
  else failure
    P-->>-A: Declined
    A-->>-B: Error message
  end
```

### state

The states one thing goes through, and what moves it on.

![state](images/diagrams/example-state.svg)

```
stateDiagram-v2
  accTitle: The states of a refund
  direction LR
  state "In review" as InReview
  [*] --> Requested: Submit
  Requested --> InReview: Assign
  InReview --> Paid: Approve
  InReview --> Rejected: Reject
  Paid --> [*]
  Rejected --> [*]
  class Paid key
```

### data-model

Tables, their fields and how they relate.

![data-model](images/diagrams/example-data-model.svg)

```
erDiagram
  accTitle: What we store about refunds
  direction LR
  Customer ||--o{ Order : places
  Order ||--o{ Refund : has
  Customer {
    uuid id PK
    text email
  }
  Order {
    uuid id PK
    uuid customer_id FK
    decimal total
  }
  Refund:::key {
    uuid id PK
    uuid order_id FK
    decimal amount
  }
```

## Shapes

Write one as a line in a `flowchart`.

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![Step](images/diagrams/shapes-step.svg) | Step | Something that happens. The usual box. | `A[Step]` |
| ![Start or end](images/diagrams/shapes-start-or-end.svg) | Start or end | Where a flow starts or stops. | `A([Start or end])` |
| ![Decision?](images/diagrams/shapes-decision.svg) | Decision? | A question. Label every arrow that leaves it. | `A{Decision?}` |
| ![Database](images/diagrams/shapes-database.svg) | Database | Where data is kept. | `A[(Database)]` |
| ![Subprocess](images/diagrams/shapes-subprocess.svg) | Subprocess | A step explained in another diagram. | `A[[Subprocess]]` |
| ![Circle](images/diagrams/shapes-circle.svg) | Circle | A point where paths meet, or a letter that continues elsewhere. | `A((Circle))` |
| ![Input or output](images/diagrams/shapes-input-or-output.svg) | Input or output | Data that comes in or goes out. | `A[/Input or output/]` |
| ![Preparation](images/diagrams/shapes-preparation.svg) | Preparation | Setting up before the main steps. | `A{{Preparation}}` |
| ![Document](images/diagrams/shapes-document.svg) | Document | A file, form or report. | `A@{ shape: doc, label: "Document" }` |
| ![Outside service](images/diagrams/shapes-outside-service.svg) | Outside service | A system that somebody else runs. | `A@{ shape: cloud, label: "Outside service" }` |

## Lines and arrows

Write one between two shapes in a `flowchart`.

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![Arrow](images/diagrams/lines-and-arrows-arrow.svg) | Arrow | What comes next. | `A --> B` |
| ![Arrow with words](images/diagrams/lines-and-arrows-arrow-with-words.svg) | Arrow with words | Why or when it goes this way. | `A -->\|Yes\| B` |
| ![Dashed arrow](images/diagrams/lines-and-arrows-dashed-arrow.svg) | Dashed arrow | Something optional, or that happens later. | `A -.-> B` |
| ![Thick arrow](images/diagrams/lines-and-arrows-thick-arrow.svg) | Thick arrow | The main path. | `A ==> B` |
| ![Line](images/diagrams/lines-and-arrows-line.svg) | Line | Two things belong together, in no order. | `A --- B` |
| ![Arrow both ways](images/diagrams/lines-and-arrows-arrow-both-ways.svg) | Arrow both ways | Two parts send to each other. | `A <--> B` |
| ![Line with dots](images/diagrams/lines-and-arrows-line-with-dots.svg) | Line with dots | Two things are joined, such as a plug and a socket. | `A o--o B` |
| ![Line with crosses](images/diagrams/lines-and-arrows-line-with-crosses.svg) | Line with crosses | The way is blocked. | `A x--x B` |

## Groups

These are whole diagrams.

### Group

Parts that belong to one system or team.

![Group](images/diagrams/groups-group.svg)

```
flowchart LR
  subgraph service [Refund service]
    A[API] --> B[Worker]
  end
```

### Lanes

Who does what: one lane for each person or team.

![Lanes](images/diagrams/groups-lanes.svg)

```
swimlane LR
  subgraph Customer
    A[Asks]
  end
  subgraph Support
    B[Answers]
  end
  A --> B
```

## Screens

Put `sketch:` and the name in front of a label.

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![phone-screen](images/diagrams/screens-phone-screen.svg) | phone-screen | A screen of a phone app. | `A[sketch:phone-screen Order list]` |
| ![browser-screen](images/diagrams/screens-browser-screen.svg) | browser-screen | A page of a website. | `A[sketch:browser-screen Checkout]` |

## Note

Add `:::note` after a shape.

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![Note](images/diagrams/note-note.svg) | Note | A remark beside the flow. Join it with a plain line. | `A[Refunds take 3 days]:::note` |

## Highlight

Add `:::key` after a shape.

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![Highlight](images/diagrams/highlight-highlight.svg) | Highlight | The one thing to notice. Use it once in a diagram. | `A[Paid back]:::key` |

## Icons

Put `sketch:` and the name in front of a label.

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![agent](images/diagrams/icons-agent.svg) | agent | An AI assistant makes a choice | `A[sketch:agent Label]` |
| ![api](images/diagrams/icons-api.svg) | api | One service calls another | `A[sketch:api Label]` |
| ![approve](images/diagrams/icons-approve.svg) | approve | Give permission to proceed | `A[sketch:approve Label]` |
| ![bank](images/diagrams/icons-bank.svg) | bank | Money moves through a bank account | `A[sketch:bank Label]` |
| ![browser](images/diagrams/icons-browser.svg) | browser | A page opens on the web | `A[sketch:browser Label]` |
| ![bug](images/diagrams/icons-bug.svg) | bug | Something in the software goes wrong | `A[sketch:bug Label]` |
| ![cache](images/diagrams/icons-cache.svg) | cache | Keep a copy for faster reads | `A[sketch:cache Label]` |
| ![calendar](images/diagrams/icons-calendar.svg) | calendar | Pick a date or schedule an event | `A[sketch:calendar Label]` |
| ![card](images/diagrams/icons-card.svg) | card | Pay by credit or debit card | `A[sketch:card Label]` |
| ![cart](images/diagrams/icons-cart.svg) | cart | Collect items before checkout | `A[sketch:cart Label]` |
| ![chart](images/diagrams/icons-chart.svg) | chart | Compare amounts across groups | `A[sketch:chart Label]` |
| ![checklist](images/diagrams/icons-checklist.svg) | checklist | Track several steps or requirements | `A[sketch:checklist Label]` |
| ![clock](images/diagrams/icons-clock.svg) | clock | Show a wait or time limit | `A[sketch:clock Label]` |
| ![cloud](images/diagrams/icons-cloud.svg) | cloud | A provider hosts a service | `A[sketch:cloud Label]` |
| ![code](images/diagrams/icons-code.svg) | code | Write or change a program | `A[sketch:code Label]` |
| ![customer](images/diagrams/icons-customer.svg) | customer | Someone buys or uses a service | `A[sketch:customer Label]` |
| ![database](images/diagrams/icons-database.svg) | database | A service reads or writes records | `A[sketch:database Label]` |
| ![deploy](images/diagrams/icons-deploy.svg) | deploy | Put a new version on a server | `A[sketch:deploy Label]` |
| ![document](images/diagrams/icons-document.svg) | document | Someone writes or reads a page | `A[sketch:document Label]` |
| ![email](images/diagrams/icons-email.svg) | email | Mail arrives or goes out | `A[sketch:email Label]` |
| ![file](images/diagrams/icons-file.svg) | file | Any file, regardless of format | `A[sketch:file Label]` |
| ![folder](images/diagrams/icons-folder.svg) | folder | Group related files | `A[sketch:folder Label]` |
| ![goal](images/diagrams/icons-goal.svg) | goal | Show the intended outcome | `A[sketch:goal Label]` |
| ![idea](images/diagrams/icons-idea.svg) | idea | Suggest a way to solve a problem | `A[sketch:idea Label]` |
| ![image](images/diagrams/icons-image.svg) | image | A photo or illustration | `A[sketch:image Label]` |
| ![internet](images/diagrams/icons-internet.svg) | internet | Traffic crosses the public internet | `A[sketch:internet Label]` |
| ![key](images/diagrams/icons-key.svg) | key | A credential grants access | `A[sketch:key Label]` |
| ![laptop](images/diagrams/icons-laptop.svg) | laptop | Work happens on a personal computer | `A[sketch:laptop Label]` |
| ![launch](images/diagrams/icons-launch.svg) | launch | Open a product to its first users | `A[sketch:launch Label]` |
| ![lock](images/diagrams/icons-lock.svg) | lock | Access is restricted | `A[sketch:lock Label]` |
| ![login](images/diagrams/icons-login.svg) | login | Someone signs in | `A[sketch:login Label]` |
| ![message](images/diagrams/icons-message.svg) | message | A chat or comment | `A[sketch:message Label]` |
| ![money](images/diagrams/icons-money.svg) | money | Show a cost or payment | `A[sketch:money Label]` |
| ![network](images/diagrams/icons-network.svg) | network | Show how devices connect | `A[sketch:network Label]` |
| ![notification](images/diagrams/icons-notification.svg) | notification | Tell someone about a change | `A[sketch:notification Label]` |
| ![package](images/diagrams/icons-package.svg) | package | Bundle files for delivery | `A[sketch:package Label]` |
| ![person](images/diagrams/icons-person.svg) | person | One person takes a step | `A[sketch:person Label]` |
| ![phone](images/diagrams/icons-phone.svg) | phone | Someone uses a mobile app | `A[sketch:phone Label]` |
| ![question](images/diagrams/icons-question.svg) | question | Ask for an answer or clarification | `A[sketch:question Label]` |
| ![queue](images/diagrams/icons-queue.svg) | queue | Jobs wait their turn | `A[sketch:queue Label]` |
| ![receipt](images/diagrams/icons-receipt.svg) | receipt | Show what someone paid for | `A[sketch:receipt Label]` |
| ![reject](images/diagrams/icons-reject.svg) | reject | Turn down a request | `A[sketch:reject Label]` |
| ![report](images/diagrams/icons-report.svg) | report | Summarize results or trends | `A[sketch:report Label]` |
| ![robot](images/diagrams/icons-robot.svg) | robot | A bot follows a set of rules | `A[sketch:robot Label]` |
| ![search](images/diagrams/icons-search.svg) | search | Look for a match | `A[sketch:search Label]` |
| ![server](images/diagrams/icons-server.svg) | server | A host handles requests | `A[sketch:server Label]` |
| ![settings](images/diagrams/icons-settings.svg) | settings | Change how something works | `A[sketch:settings Label]` |
| ![shield](images/diagrams/icons-shield.svg) | shield | A safeguard protects people or data | `A[sketch:shield Label]` |
| ![storage](images/diagrams/icons-storage.svg) | storage | Keep files for later use | `A[sketch:storage Label]` |
| ![support](images/diagrams/icons-support.svg) | support | Someone asks for or gives help | `A[sketch:support Label]` |
| ![team](images/diagrams/icons-team.svg) | team | A group shares the work | `A[sketch:team Label]` |
| ![terminal](images/diagrams/icons-terminal.svg) | terminal | Run a command in a shell | `A[sketch:terminal Label]` |
| ![test](images/diagrams/icons-test.svg) | test | Check that a change works | `A[sketch:test Label]` |
| ![warning](images/diagrams/icons-warning.svg) | warning | Flag a risk before proceeding | `A[sketch:warning Label]` |
| ![webhook](images/diagrams/icons-webhook.svg) | webhook | An event triggers a call back | `A[sketch:webhook Label]` |
| ![worker](images/diagrams/icons-worker.svg) | worker | A background process runs a job | `A[sketch:worker Label]` |
