/** Small, complete diagrams to start from. Each one draws without a single warning. */
export interface Example {
  kind: string;
  use: string;
  code: string;
}

export const examples: Example[] = [
  {
    kind: "flow",
    use: "Steps in order, with a decision or two.",
    code: `flowchart LR
  accTitle: How a refund request is handled
  request([Refund request]) --> check[sketch:robot Agent checks]
  check --> over{Over $500?}:::key
  over -->|Yes| approve[sketch:person Person approves]
  over -->|No| paid[Paid back automatically]
  approve --> told([Customer told])
  paid --> told`,
  },
  {
    kind: "decision-tree",
    use: "Questions that lead to one of several answers.",
    code: `flowchart TD
  accTitle: How to pay a refund
  receipt{Has receipt?}:::key
  receipt -->|Yes| card{Card used?}
  receipt -->|No| order{Order ID?}
  card -->|Yes| toCard[Refund to card]
  card -->|No| cash[Refund in cash]
  order -->|Yes| find[Find the order]
  order -->|No| proof[Ask for proof]`,
  },
  {
    kind: "user-flow",
    use: "Screens, and what a person taps to get from one to the next.",
    code: `flowchart LR
  accTitle: How a person asks for a refund
  orders[sketch:phone-screen Order list] -->|Taps an order| details[sketch:phone-screen Order details]
  details -->|Taps Refund| days{Within 30 days?}
  days -->|Yes| reason[sketch:phone-screen Reason form]:::key
  days -->|No| late[sketch:phone-screen Too late]`,
  },
  {
    kind: "journey",
    use: "Who does what: one lane for each person, team or system.",
    code: `swimlane LR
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
  ask --> check --> approve --> refund --> email --> read`,
  },
  {
    kind: "architecture",
    use: "The parts of a system, grouped, and what talks to what.",
    code: `flowchart LR
  accTitle: The parts of the refund service
  subgraph clients [Clients]
    browser[sketch:browser Browser]
    phone[sketch:phone Phone]
  end
  subgraph service [Refund service]
    api[sketch:server API] --> database[(Database)]
    api -.->|Jobs| worker[Worker]:::key
  end
  browser --> api
  phone --> api
  worker --> payments@{ shape: cloud, label: "Payment service" }`,
  },
  {
    kind: "sequence",
    use: "Messages between a few parts, in the order they are sent.",
    code: `sequenceDiagram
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
  end`,
  },
  {
    kind: "state",
    use: "The states one thing goes through, and what moves it on.",
    code: `stateDiagram-v2
  accTitle: The states of a refund
  direction LR
  state "In review" as InReview
  [*] --> Requested: Submit
  Requested --> InReview: Assign
  InReview --> Paid: Approve
  InReview --> Rejected: Reject
  Paid --> [*]
  Rejected --> [*]
  class Paid key`,
  },
  {
    kind: "data-model",
    use: "Tables, their fields and how they relate.",
    code: `erDiagram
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
  }`,
  },
];
