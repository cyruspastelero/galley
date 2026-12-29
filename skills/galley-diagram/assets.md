<!-- Made by `pnpm assets` from src/sketch/catalogue.ts. Do not edit. -->

# Everything a diagram can be drawn with

For whole diagrams to start from, run `galley draw --example`.

## Shapes

Write one as a line in a `flowchart`.

- Step: `A[Step]` Something that happens. The usual box.
- Start or end: `A([Start or end])` Where a flow starts or stops.
- Decision?: `A{Decision?}` A question. Label every arrow that leaves it.
- Database: `A[(Database)]` Where data is kept.
- Subprocess: `A[[Subprocess]]` A step explained in another diagram.
- Circle: `A((Circle))` A point where paths meet, or a letter that continues elsewhere.
- Input or output: `A[/Input or output/]` Data that comes in or goes out.
- Preparation: `A{{Preparation}}` Setting up before the main steps.
- Document: `A@{ shape: doc, label: "Document" }` A file, form or report.
- Outside service: `A@{ shape: cloud, label: "Outside service" }` A system that somebody else runs.

## Lines and arrows

Write one between two shapes in a `flowchart`.

- Arrow: `A --> B` What comes next.
- Arrow with words: `A -->|Yes| B` Why or when it goes this way.
- Dashed arrow: `A -.-> B` Something optional, or that happens later.
- Thick arrow: `A ==> B` The main path.
- Line: `A --- B` Two things belong together, in no order.
- Arrow both ways: `A <--> B` Two parts send to each other.
- Line with dots: `A o--o B` Two things are joined, such as a plug and a socket.
- Line with crosses: `A x--x B` The way is blocked.

## Groups

These are whole diagrams.

**Group.** Parts that belong to one system or team.

```mermaid
flowchart LR
  subgraph service [Refund service]
    A[API] --> B[Worker]
  end
```

**Lanes.** Who does what: one lane for each person or team.

```mermaid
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

- phone-screen: `A[sketch:phone-screen Order list]` A screen of a phone app.
- browser-screen: `A[sketch:browser-screen Checkout]` A page of a website.

## Note

Add `:::note` after a shape.

- Note: `A[Refunds take 3 days]:::note` A remark beside the flow. Join it with a plain line.

## Highlight

Add `:::key` after a shape.

- Highlight: `A[Paid back]:::key` The one thing to notice. Use it once in a diagram.

## Icons

Put `sketch:` and the name in front of a label. For example: `A[sketch:lock Sign in]`

- `agent`: An AI assistant makes a choice (ai, assistant, spark)
- `api`: One service calls another (endpoint, request, response)
- `approve`: Give permission to proceed (accept, yes, check)
- `bank`: Money moves through a bank account (finance, transfer, account)
- `browser`: A page opens on the web (web, window, tab)
- `bug`: Something in the software goes wrong (defect, error, issue)
- `cache`: Keep a copy for faster reads (memory, temporary, speed)
- `calendar`: Pick a date or schedule an event (date, day, schedule)
- `card`: Pay by credit or debit card (credit, debit, payment)
- `cart`: Collect items before checkout (basket, shopping, order)
- `chart`: Compare amounts across groups (bars, graph, data)
- `checklist`: Track several steps or requirements (tasks, list, todo)
- `clock`: Show a wait or time limit (timer, delay, timeout)
- `cloud`: A provider hosts a service (hosting, remote, infrastructure)
- `code`: Write or change a program (source, script, programming)
- `customer`: Someone buys or uses a service (buyer, client, shopper)
- `database`: A service reads or writes records (data, sql, table)
- `deploy`: Put a new version on a server (release, publish, rollout)
- `document`: Someone writes or reads a page (text, paper, article)
- `email`: Mail arrives or goes out (mail, envelope, inbox)
- `file`: Any file, regardless of format (attachment, upload, download)
- `folder`: Group related files (directory, collection, path)
- `goal`: Show the intended outcome (target, aim, objective)
- `idea`: Suggest a way to solve a problem (bulb, suggestion, insight)
- `image`: A photo or illustration (picture, photo, graphic)
- `internet`: Traffic crosses the public internet (globe, web, online)
- `key`: A credential grants access (token, secret, password)
- `laptop`: Work happens on a personal computer (computer, notebook, desktop)
- `launch`: Open a product to its first users (rocket, start, release)
- `lock`: Access is restricted (private, secure, closed)
- `login`: Someone signs in (signin, access, authentication)
- `message`: A chat or comment (chat, reply, bubble)
- `money`: Show a cost or payment (cash, price, funds)
- `network`: Show how devices connect (nodes, links, topology)
- `notification`: Tell someone about a change (alert, bell, reminder)
- `package`: Bundle files for delivery (box, bundle, artifact)
- `person`: One person takes a step (user, human, individual)
- `phone`: Someone uses a mobile app (mobile, handset, smartphone)
- `question`: Ask for an answer or clarification (ask, unknown, help)
- `queue`: Jobs wait their turn (backlog, buffer, fifo)
- `receipt`: Show what someone paid for (bill, purchase, invoice)
- `reject`: Turn down a request (deny, no, decline)
- `report`: Summarize results or trends (analysis, summary, metrics)
- `robot`: A bot follows a set of rules (bot, automation, machine)
- `search`: Look for a match (find, lookup, magnifier)
- `server`: A host handles requests (host, backend, rack)
- `settings`: Change how something works (gear, preferences, options)
- `shield`: A safeguard protects people or data (security, protection, safety)
- `storage`: Keep files for later use (archive, disk, bucket)
- `support`: Someone asks for or gives help (help, headset, service)
- `team`: A group shares the work (group, people, staff)
- `terminal`: Run a command in a shell (console, cli, prompt)
- `test`: Check that a change works (verify, qa, experiment)
- `warning`: Flag a risk before proceeding (caution, danger, alert)
- `webhook`: An event triggers a call back (callback, event, trigger)
- `worker`: A background process runs a job (task, job, process)
