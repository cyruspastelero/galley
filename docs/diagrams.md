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

### Frontend

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![frontend](images/diagrams/icons-frontend.svg) | frontend | The code that runs in the browser | `A[sketch:frontend Label]` |
| ![browser](images/diagrams/icons-browser.svg) | browser | A page opens on the web | `A[sketch:browser Label]` |
| ![phone](images/diagrams/icons-phone.svg) | phone | Someone uses a mobile app | `A[sketch:phone Label]` |
| ![laptop](images/diagrams/icons-laptop.svg) | laptop | Work happens on a personal computer | `A[sketch:laptop Label]` |
| ![component](images/diagrams/icons-component.svg) | component | A piece of the screen used again | `A[sketch:component Label]` |
| ![layout](images/diagrams/icons-layout.svg) | layout | How a page is divided | `A[sketch:layout Label]` |
| ![form](images/diagrams/icons-form.svg) | form | A person fills in fields | `A[sketch:form Label]` |
| ![button](images/diagrams/icons-button.svg) | button | A person clicks something | `A[sketch:button Label]` |
| ![modal](images/diagrams/icons-modal.svg) | modal | A window opens over the page | `A[sketch:modal Label]` |
| ![responsive](images/diagrams/icons-responsive.svg) | responsive | One page on every screen size | `A[sketch:responsive Label]` |

### Backend

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![server](images/diagrams/icons-server.svg) | server | A host handles requests | `A[sketch:server Label]` |
| ![api](images/diagrams/icons-api.svg) | api | One service calls another | `A[sketch:api Label]` |
| ![backend](images/diagrams/icons-backend.svg) | backend | The code that runs on the server | `A[sketch:backend Label]` |
| ![service](images/diagrams/icons-service.svg) | service | A part of the system that does one job | `A[sketch:service Label]` |
| ![webhook](images/diagrams/icons-webhook.svg) | webhook | An event triggers a call back | `A[sketch:webhook Label]` |
| ![worker](images/diagrams/icons-worker.svg) | worker | A background process runs a job | `A[sketch:worker Label]` |
| ![container](images/diagrams/icons-container.svg) | container | An app is packed with what it needs | `A[sketch:container Label]` |
| ![cluster](images/diagrams/icons-cluster.svg) | cluster | Several machines work as one | `A[sketch:cluster Label]` |
| ![function](images/diagrams/icons-function.svg) | function | A small piece of code runs on demand | `A[sketch:function Label]` |
| ![microservice](images/diagrams/icons-microservice.svg) | microservice | A small service with one job | `A[sketch:microservice Label]` |
| ![scheduler](images/diagrams/icons-scheduler.svg) | scheduler | A job runs again and again | `A[sketch:scheduler Label]` |
| ![event-bus](images/diagrams/icons-event-bus.svg) | event-bus | Services hear about events | `A[sketch:event-bus Label]` |
| ![monitoring](images/diagrams/icons-monitoring.svg) | monitoring | Someone watches the health of a system | `A[sketch:monitoring Label]` |
| ![logs](images/diagrams/icons-logs.svg) | logs | A record of what happened | `A[sketch:logs Label]` |
| ![vm](images/diagrams/icons-vm.svg) | vm | A computer inside a computer | `A[sketch:vm Label]` |
| ![autoscale](images/diagrams/icons-autoscale.svg) | autoscale | More machines start when it gets busy | `A[sketch:autoscale Label]` |
| ![rate-limit](images/diagrams/icons-rate-limit.svg) | rate-limit | Too many requests are slowed down | `A[sketch:rate-limit Label]` |
| ![middleware](images/diagrams/icons-middleware.svg) | middleware | Code that every request passes through | `A[sketch:middleware Label]` |
| ![websocket](images/diagrams/icons-websocket.svg) | websocket | A connection that stays open | `A[sketch:websocket Label]` |
| ![health-check](images/diagrams/icons-health-check.svg) | health-check | Is it still running? | `A[sketch:health-check Label]` |

### Data

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![database](images/diagrams/icons-database.svg) | database | A service reads or writes records | `A[sketch:database Label]` |
| ![table](images/diagrams/icons-table.svg) | table | Rows and columns in a database | `A[sketch:table Label]` |
| ![queue](images/diagrams/icons-queue.svg) | queue | Jobs wait their turn | `A[sketch:queue Label]` |
| ![cache](images/diagrams/icons-cache.svg) | cache | Keep a copy for faster reads | `A[sketch:cache Label]` |
| ![storage](images/diagrams/icons-storage.svg) | storage | Keep files for later use | `A[sketch:storage Label]` |
| ![stream](images/diagrams/icons-stream.svg) | stream | Events keep flowing in order | `A[sketch:stream Label]` |
| ![pipeline](images/diagrams/icons-pipeline.svg) | pipeline | Data or code moves through stages | `A[sketch:pipeline Label]` |
| ![search-index](images/diagrams/icons-search-index.svg) | search-index | Text is made quick to find | `A[sketch:search-index Label]` |
| ![data-warehouse](images/diagrams/icons-data-warehouse.svg) | data-warehouse | Data is gathered for reports | `A[sketch:data-warehouse Label]` |
| ![replica](images/diagrams/icons-replica.svg) | replica | A second copy of a database | `A[sketch:replica Label]` |
| ![backup](images/diagrams/icons-backup.svg) | backup | A copy is kept in case of trouble | `A[sketch:backup Label]` |
| ![migration](images/diagrams/icons-migration.svg) | migration | A database moves to a new shape | `A[sketch:migration Label]` |

### Network

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![load-balancer](images/diagrams/icons-load-balancer.svg) | load-balancer | Traffic is shared between servers | `A[sketch:load-balancer Label]` |
| ![gateway](images/diagrams/icons-gateway.svg) | gateway | One door in front of many services | `A[sketch:gateway Label]` |
| ![cloud](images/diagrams/icons-cloud.svg) | cloud | A provider hosts a service | `A[sketch:cloud Label]` |
| ![network](images/diagrams/icons-network.svg) | network | Show how devices connect | `A[sketch:network Label]` |
| ![internet](images/diagrams/icons-internet.svg) | internet | Traffic crosses the public internet | `A[sketch:internet Label]` |
| ![proxy](images/diagrams/icons-proxy.svg) | proxy | A server passes requests on | `A[sketch:proxy Label]` |
| ![firewall](images/diagrams/icons-firewall.svg) | firewall | Unwanted traffic is stopped | `A[sketch:firewall Label]` |
| ![cdn](images/diagrams/icons-cdn.svg) | cdn | Files are served from nearby | `A[sketch:cdn Label]` |
| ![dns](images/diagrams/icons-dns.svg) | dns | A name points to an address | `A[sketch:dns Label]` |
| ![endpoint](images/diagrams/icons-endpoint.svg) | endpoint | An address that answers requests | `A[sketch:endpoint Label]` |

### Google Cloud

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![gcp-cloud-run](images/diagrams/icons-gcp-cloud-run.svg) | gcp-cloud-run | Cloud Run: containers without servers | `A[sketch:gcp-cloud-run Label]` |
| ![gcp-functions](images/diagrams/icons-gcp-functions.svg) | gcp-functions | Cloud Run functions: code that answers an event | `A[sketch:gcp-functions Label]` |
| ![gcp-compute-engine](images/diagrams/icons-gcp-compute-engine.svg) | gcp-compute-engine | Compute Engine: virtual machines | `A[sketch:gcp-compute-engine Label]` |
| ![gcp-gke](images/diagrams/icons-gcp-gke.svg) | gcp-gke | Google Kubernetes Engine: containers in a cluster | `A[sketch:gcp-gke Label]` |
| ![gcp-app-engine](images/diagrams/icons-gcp-app-engine.svg) | gcp-app-engine | App Engine: a web app that is run for you | `A[sketch:gcp-app-engine Label]` |
| ![gcp-cloud-storage](images/diagrams/icons-gcp-cloud-storage.svg) | gcp-cloud-storage | Cloud Storage: files in a bucket | `A[sketch:gcp-cloud-storage Label]` |
| ![gcp-cloud-sql](images/diagrams/icons-gcp-cloud-sql.svg) | gcp-cloud-sql | Cloud SQL: Postgres, MySQL or SQL Server | `A[sketch:gcp-cloud-sql Label]` |
| ![gcp-spanner](images/diagrams/icons-gcp-spanner.svg) | gcp-spanner | Spanner: a database that spans the world | `A[sketch:gcp-spanner Label]` |
| ![gcp-firestore](images/diagrams/icons-gcp-firestore.svg) | gcp-firestore | Firestore: documents that sync | `A[sketch:gcp-firestore Label]` |
| ![gcp-bigtable](images/diagrams/icons-gcp-bigtable.svg) | gcp-bigtable | Bigtable: very large, very fast tables | `A[sketch:gcp-bigtable Label]` |
| ![gcp-bigquery](images/diagrams/icons-gcp-bigquery.svg) | gcp-bigquery | BigQuery: questions over lots of data | `A[sketch:gcp-bigquery Label]` |
| ![gcp-memorystore](images/diagrams/icons-gcp-memorystore.svg) | gcp-memorystore | Memorystore: Redis or Valkey in memory | `A[sketch:gcp-memorystore Label]` |
| ![gcp-pubsub](images/diagrams/icons-gcp-pubsub.svg) | gcp-pubsub | Pub/Sub: messages sent to many services | `A[sketch:gcp-pubsub Label]` |
| ![gcp-cloud-tasks](images/diagrams/icons-gcp-cloud-tasks.svg) | gcp-cloud-tasks | Cloud Tasks: work that waits its turn | `A[sketch:gcp-cloud-tasks Label]` |
| ![gcp-cloud-scheduler](images/diagrams/icons-gcp-cloud-scheduler.svg) | gcp-cloud-scheduler | Cloud Scheduler: jobs at set times | `A[sketch:gcp-cloud-scheduler Label]` |
| ![gcp-eventarc](images/diagrams/icons-gcp-eventarc.svg) | gcp-eventarc | Eventarc: events sent to where they are needed | `A[sketch:gcp-eventarc Label]` |
| ![gcp-workflows](images/diagrams/icons-gcp-workflows.svg) | gcp-workflows | Workflows: steps across services | `A[sketch:gcp-workflows Label]` |
| ![gcp-dataflow](images/diagrams/icons-gcp-dataflow.svg) | gcp-dataflow | Dataflow: data shaped as it moves | `A[sketch:gcp-dataflow Label]` |
| ![gcp-load-balancing](images/diagrams/icons-gcp-load-balancing.svg) | gcp-load-balancing | Cloud Load Balancing: traffic shared around the world | `A[sketch:gcp-load-balancing Label]` |
| ![gcp-cloud-cdn](images/diagrams/icons-gcp-cloud-cdn.svg) | gcp-cloud-cdn | Cloud CDN: files served from nearby | `A[sketch:gcp-cloud-cdn Label]` |
| ![gcp-cloud-dns](images/diagrams/icons-gcp-cloud-dns.svg) | gcp-cloud-dns | Cloud DNS: names that point to addresses | `A[sketch:gcp-cloud-dns Label]` |
| ![gcp-cloud-armor](images/diagrams/icons-gcp-cloud-armor.svg) | gcp-cloud-armor | Cloud Armor: attacks are stopped at the edge | `A[sketch:gcp-cloud-armor Label]` |
| ![gcp-api-gateway](images/diagrams/icons-gcp-api-gateway.svg) | gcp-api-gateway | API Gateway: one door to your APIs | `A[sketch:gcp-api-gateway Label]` |
| ![gcp-vpc](images/diagrams/icons-gcp-vpc.svg) | gcp-vpc | VPC: a private network | `A[sketch:gcp-vpc Label]` |
| ![gcp-iam](images/diagrams/icons-gcp-iam.svg) | gcp-iam | IAM: who may do what | `A[sketch:gcp-iam Label]` |
| ![gcp-secret-manager](images/diagrams/icons-gcp-secret-manager.svg) | gcp-secret-manager | Secret Manager: passwords and keys kept safe | `A[sketch:gcp-secret-manager Label]` |
| ![gcp-kms](images/diagrams/icons-gcp-kms.svg) | gcp-kms | Cloud KMS: keys that encrypt data | `A[sketch:gcp-kms Label]` |
| ![gcp-cloud-build](images/diagrams/icons-gcp-cloud-build.svg) | gcp-cloud-build | Cloud Build: code is built and tested | `A[sketch:gcp-cloud-build Label]` |
| ![gcp-artifact-registry](images/diagrams/icons-gcp-artifact-registry.svg) | gcp-artifact-registry | Artifact Registry: images and packages on a shelf | `A[sketch:gcp-artifact-registry Label]` |
| ![gcp-cloud-logging](images/diagrams/icons-gcp-cloud-logging.svg) | gcp-cloud-logging | Cloud Logging: what happened, in order | `A[sketch:gcp-cloud-logging Label]` |
| ![gcp-cloud-monitoring](images/diagrams/icons-gcp-cloud-monitoring.svg) | gcp-cloud-monitoring | Cloud Monitoring: graphs and alerts | `A[sketch:gcp-cloud-monitoring Label]` |
| ![gcp-vertex-ai](images/diagrams/icons-gcp-vertex-ai.svg) | gcp-vertex-ai | Vertex AI: models are trained and run | `A[sketch:gcp-vertex-ai Label]` |

### Code

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![code](images/diagrams/icons-code.svg) | code | Write or change a program | `A[sketch:code Label]` |
| ![terminal](images/diagrams/icons-terminal.svg) | terminal | Run a command in a shell | `A[sketch:terminal Label]` |
| ![bug](images/diagrams/icons-bug.svg) | bug | Something in the software goes wrong | `A[sketch:bug Label]` |
| ![test](images/diagrams/icons-test.svg) | test | Check that a change works | `A[sketch:test Label]` |
| ![deploy](images/diagrams/icons-deploy.svg) | deploy | Put a new version on a server | `A[sketch:deploy Label]` |
| ![package](images/diagrams/icons-package.svg) | package | Bundle files for delivery | `A[sketch:package Label]` |
| ![settings](images/diagrams/icons-settings.svg) | settings | Change how something works | `A[sketch:settings Label]` |
| ![git-branch](images/diagrams/icons-git-branch.svg) | git-branch | Work happens beside the main code | `A[sketch:git-branch Label]` |
| ![pull-request](images/diagrams/icons-pull-request.svg) | pull-request | A change waits for review | `A[sketch:pull-request Label]` |
| ![repository](images/diagrams/icons-repository.svg) | repository | Where the code is kept | `A[sketch:repository Label]` |
| ![ci-cd](images/diagrams/icons-ci-cd.svg) | ci-cd | Every change is built, tested and shipped | `A[sketch:ci-cd Label]` |
| ![release](images/diagrams/icons-release.svg) | release | A version gets its number | `A[sketch:release Label]` |
| ![feature-flag](images/diagrams/icons-feature-flag.svg) | feature-flag | A feature is switched on or off | `A[sketch:feature-flag Label]` |

### Security

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![key](images/diagrams/icons-key.svg) | key | A credential grants access | `A[sketch:key Label]` |
| ![lock](images/diagrams/icons-lock.svg) | lock | Access is restricted | `A[sketch:lock Label]` |
| ![shield](images/diagrams/icons-shield.svg) | shield | A safeguard protects people or data | `A[sketch:shield Label]` |
| ![login](images/diagrams/icons-login.svg) | login | Someone signs in | `A[sketch:login Label]` |
| ![secret](images/diagrams/icons-secret.svg) | secret | A password that code can use | `A[sketch:secret Label]` |
| ![token](images/diagrams/icons-token.svg) | token | Proof that a request is allowed | `A[sketch:token Label]` |
| ![cookie](images/diagrams/icons-cookie.svg) | cookie | The browser remembers a visitor | `A[sketch:cookie Label]` |
| ![certificate](images/diagrams/icons-certificate.svg) | certificate | Proof that a site is who it says | `A[sketch:certificate Label]` |

### Files

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![file](images/diagrams/icons-file.svg) | file | Any file, regardless of format | `A[sketch:file Label]` |
| ![folder](images/diagrams/icons-folder.svg) | folder | Group related files | `A[sketch:folder Label]` |
| ![document](images/diagrams/icons-document.svg) | document | Someone writes or reads a page | `A[sketch:document Label]` |
| ![image](images/diagrams/icons-image.svg) | image | A photo or illustration | `A[sketch:image Label]` |
| ![receipt](images/diagrams/icons-receipt.svg) | receipt | Show what someone paid for | `A[sketch:receipt Label]` |
| ![report](images/diagrams/icons-report.svg) | report | Summarize results or trends | `A[sketch:report Label]` |
| ![checklist](images/diagrams/icons-checklist.svg) | checklist | Track several steps or requirements | `A[sketch:checklist Label]` |

### People

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![person](images/diagrams/icons-person.svg) | person | One person takes a step | `A[sketch:person Label]` |
| ![team](images/diagrams/icons-team.svg) | team | A group shares the work | `A[sketch:team Label]` |
| ![customer](images/diagrams/icons-customer.svg) | customer | Someone buys or uses a service | `A[sketch:customer Label]` |
| ![support](images/diagrams/icons-support.svg) | support | Someone asks for or gives help | `A[sketch:support Label]` |
| ![agent](images/diagrams/icons-agent.svg) | agent | An AI assistant makes a choice | `A[sketch:agent Label]` |
| ![robot](images/diagrams/icons-robot.svg) | robot | A bot follows a set of rules | `A[sketch:robot Label]` |

### Messages

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![message](images/diagrams/icons-message.svg) | message | A chat or comment | `A[sketch:message Label]` |
| ![email](images/diagrams/icons-email.svg) | email | Mail arrives or goes out | `A[sketch:email Label]` |
| ![notification](images/diagrams/icons-notification.svg) | notification | Tell someone about a change | `A[sketch:notification Label]` |

### Business

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![clock](images/diagrams/icons-clock.svg) | clock | Show a wait or time limit | `A[sketch:clock Label]` |
| ![calendar](images/diagrams/icons-calendar.svg) | calendar | Pick a date or schedule an event | `A[sketch:calendar Label]` |
| ![money](images/diagrams/icons-money.svg) | money | Show a cost or payment | `A[sketch:money Label]` |
| ![card](images/diagrams/icons-card.svg) | card | Pay by credit or debit card | `A[sketch:card Label]` |
| ![bank](images/diagrams/icons-bank.svg) | bank | Money moves through a bank account | `A[sketch:bank Label]` |
| ![cart](images/diagrams/icons-cart.svg) | cart | Collect items before checkout | `A[sketch:cart Label]` |
| ![chart](images/diagrams/icons-chart.svg) | chart | Compare amounts across groups | `A[sketch:chart Label]` |
| ![idea](images/diagrams/icons-idea.svg) | idea | Suggest a way to solve a problem | `A[sketch:idea Label]` |
| ![goal](images/diagrams/icons-goal.svg) | goal | Show the intended outcome | `A[sketch:goal Label]` |
| ![launch](images/diagrams/icons-launch.svg) | launch | Open a product to its first users | `A[sketch:launch Label]` |

### Status

| Drawing | Name | When to use it | Mermaid |
|---|---|---|---|
| ![search](images/diagrams/icons-search.svg) | search | Look for a match | `A[sketch:search Label]` |
| ![approve](images/diagrams/icons-approve.svg) | approve | Give permission to proceed | `A[sketch:approve Label]` |
| ![reject](images/diagrams/icons-reject.svg) | reject | Turn down a request | `A[sketch:reject Label]` |
| ![warning](images/diagrams/icons-warning.svg) | warning | Flag a risk before proceeding | `A[sketch:warning Label]` |
| ![question](images/diagrams/icons-question.svg) | question | Ask for an answer or clarification | `A[sketch:question Label]` |
