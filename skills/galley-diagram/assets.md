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

### Frontend

- `frontend`: The code that runs in the browser (client-side, react, ui, spa)
- `browser`: A page opens on the web (web, window, tab)
- `phone`: Someone uses a mobile app (mobile, handset, smartphone)
- `laptop`: Work happens on a personal computer (computer, notebook, desktop)
- `component`: A piece of the screen used again (puzzle, widget, module, react)
- `layout`: How a page is divided (grid, dashboard, wireframe, sidebar)
- `form`: A person fills in fields (input, fields, submit, signup)
- `button`: A person clicks something (click, cta, cursor, press)
- `modal`: A window opens over the page (dialog, popup, overlay, window)
- `responsive`: One page on every screen size (mobile, desktop, breakpoints, screens)

### Backend

- `server`: A host handles requests (host, backend, rack)
- `api`: One service calls another (endpoint, request, response)
- `backend`: The code that runs on the server (server-side, app-server, node, django)
- `service`: A part of the system that does one job (app, daemon, gear, process)
- `webhook`: An event triggers a call back (callback, event, trigger)
- `worker`: A background process runs a job (task, job, process)
- `container`: An app is packed with what it needs (docker, image, pod, oci)
- `cluster`: Several machines work as one (kubernetes, k8s, nodes, swarm)
- `function`: A small piece of code runs on demand (lambda, serverless, faas, edge)
- `microservice`: A small service with one job (service, module, component, backend)
- `scheduler`: A job runs again and again (cron, timer, recurring, job)
- `event-bus`: Services hear about events (message-bus, broker, rabbitmq, eventbridge)
- `monitoring`: Someone watches the health of a system (metrics, grafana, datadog, observability)
- `logs`: A record of what happened (log, history, trace, audit)
- `vm`: A computer inside a computer (virtual-machine, instance, ec2, droplet)
- `autoscale`: More machines start when it gets busy (scale, elastic, grow, autoscaling)
- `rate-limit`: Too many requests are slowed down (throttle, quota, limit, speed)
- `middleware`: Code that every request passes through (interceptor, filter, handler, express)
- `websocket`: A connection that stays open (socket, realtime, live, plug)
- `health-check`: Is it still running? (uptime, heartbeat, ping, status)

### Data

- `database`: A service reads or writes records (data, sql, table)
- `table`: Rows and columns in a database (rows, columns, schema, model)
- `queue`: Jobs wait their turn (backlog, buffer, fifo)
- `cache`: Keep a copy for faster reads (memory, temporary, speed)
- `storage`: Keep files for later use (archive, disk, bucket)
- `stream`: Events keep flowing in order (kafka, kinesis, events, realtime)
- `pipeline`: Data or code moves through stages (etl, ci, stages, process)
- `search-index`: Text is made quick to find (elasticsearch, opensearch, algolia, lookup)
- `data-warehouse`: Data is gathered for reports (warehouse, snowflake, redshift, lake)
- `replica`: A second copy of a database (copy, read-replica, standby, failover)
- `backup`: A copy is kept in case of trouble (snapshot, restore, recovery, copy)
- `migration`: A database moves to a new shape (schema, move, upgrade, prisma)

### Network

- `load-balancer`: Traffic is shared between servers (lb, balancer, traffic, haproxy, nginx)
- `gateway`: One door in front of many services (api-gateway, entry, ingress, kong)
- `cloud`: A provider hosts a service (hosting, remote, infrastructure)
- `network`: Show how devices connect (nodes, links, topology)
- `internet`: Traffic crosses the public internet (globe, web, online)
- `proxy`: A server passes requests on (reverse-proxy, forward, nginx, envoy)
- `firewall`: Unwanted traffic is stopped (wall, waf, block, bricks)
- `cdn`: Files are served from nearby (edge, cloudflare, fastly, delivery)
- `dns`: A name points to an address (domain, nameserver, signpost, route53)
- `endpoint`: An address that answers requests (route, url, rest, http)

### Google Cloud

- `gcp-cloud-run`: Cloud Run: containers without servers (serverless, container, run, google)
- `gcp-functions`: Cloud Run functions: code that answers an event (cloud-functions, serverless, faas, google)
- `gcp-compute-engine`: Compute Engine: virtual machines (gce, vm, cpu, google)
- `gcp-gke`: Google Kubernetes Engine: containers in a cluster (kubernetes, k8s, cluster, google)
- `gcp-app-engine`: App Engine: a web app that is run for you (gae, paas, hosting, google)
- `gcp-cloud-storage`: Cloud Storage: files in a bucket (gcs, bucket, objects, google)
- `gcp-cloud-sql`: Cloud SQL: Postgres, MySQL or SQL Server (postgres, mysql, database, google)
- `gcp-spanner`: Spanner: a database that spans the world (database, global, sql, google)
- `gcp-firestore`: Firestore: documents that sync (nosql, documents, firebase, google)
- `gcp-bigtable`: Bigtable: very large, very fast tables (nosql, table, wide-column, google)
- `gcp-bigquery`: BigQuery: questions over lots of data (analytics, warehouse, sql, google)
- `gcp-memorystore`: Memorystore: Redis or Valkey in memory (redis, valkey, cache, google)
- `gcp-pubsub`: Pub/Sub: messages sent to many services (messages, topic, queue, google)
- `gcp-cloud-tasks`: Cloud Tasks: work that waits its turn (queue, jobs, tasks, google)
- `gcp-cloud-scheduler`: Cloud Scheduler: jobs at set times (cron, timer, schedule, google)
- `gcp-eventarc`: Eventarc: events sent to where they are needed (events, trigger, routing, google)
- `gcp-workflows`: Workflows: steps across services (orchestration, steps, process, google)
- `gcp-dataflow`: Dataflow: data shaped as it moves (beam, streaming, etl, google)
- `gcp-load-balancing`: Cloud Load Balancing: traffic shared around the world (load-balancer, traffic, lb, google)
- `gcp-cloud-cdn`: Cloud CDN: files served from nearby (cdn, edge, cache, google)
- `gcp-cloud-dns`: Cloud DNS: names that point to addresses (dns, domain, nameserver, google)
- `gcp-cloud-armor`: Cloud Armor: attacks are stopped at the edge (waf, firewall, ddos, google)
- `gcp-api-gateway`: API Gateway: one door to your APIs (gateway, apigee, endpoints, google)
- `gcp-vpc`: VPC: a private network (network, subnet, private, google)
- `gcp-iam`: IAM: who may do what (permissions, roles, access, google)
- `gcp-secret-manager`: Secret Manager: passwords and keys kept safe (secrets, vault, credentials, google)
- `gcp-kms`: Cloud KMS: keys that encrypt data (encryption, key, crypto, google)
- `gcp-cloud-build`: Cloud Build: code is built and tested (ci, build, pipeline, google)
- `gcp-artifact-registry`: Artifact Registry: images and packages on a shelf (registry, gcr, images, google)
- `gcp-cloud-logging`: Cloud Logging: what happened, in order (logs, stackdriver, audit, google)
- `gcp-cloud-monitoring`: Cloud Monitoring: graphs and alerts (metrics, alerts, stackdriver, google)
- `gcp-vertex-ai`: Vertex AI: models are trained and run (ai, ml, gemini, google)

### Code

- `code`: Write or change a program (source, script, programming)
- `terminal`: Run a command in a shell (console, cli, prompt)
- `bug`: Something in the software goes wrong (defect, error, issue)
- `test`: Check that a change works (verify, qa, experiment)
- `deploy`: Put a new version on a server (release, publish, rollout)
- `package`: Bundle files for delivery (box, bundle, artifact)
- `settings`: Change how something works (gear, preferences, options)
- `git-branch`: Work happens beside the main code (git, branch, fork, version)
- `pull-request`: A change waits for review (pr, merge-request, review, github)
- `repository`: Where the code is kept (repo, git, github, monorepo)
- `ci-cd`: Every change is built, tested and shipped (continuous, github-actions, jenkins, devops)
- `release`: A version gets its number (tag, version, semver, changelog)
- `feature-flag`: A feature is switched on or off (toggle, switch, experiment, launchdarkly)

### Security

- `key`: A credential grants access (token, secret, password)
- `lock`: Access is restricted (private, secure, closed)
- `shield`: A safeguard protects people or data (security, protection, safety)
- `login`: Someone signs in (signin, access, authentication)
- `secret`: A password that code can use (env, credential, token, vault)
- `token`: Proof that a request is allowed (jwt, bearer, api-key, oauth)
- `cookie`: The browser remembers a visitor (session, consent, tracking, storage)
- `certificate`: Proof that a site is who it says (tls, ssl, https, cert)

### Files

- `file`: Any file, regardless of format (attachment, upload, download)
- `folder`: Group related files (directory, collection, path)
- `document`: Someone writes or reads a page (text, paper, article)
- `image`: A photo or illustration (picture, photo, graphic)
- `receipt`: Show what someone paid for (bill, purchase, invoice)
- `report`: Summarize results or trends (analysis, summary, metrics)
- `checklist`: Track several steps or requirements (tasks, list, todo)

### People

- `person`: One person takes a step (user, human, individual)
- `team`: A group shares the work (group, people, staff)
- `customer`: Someone buys or uses a service (buyer, client, shopper)
- `support`: Someone asks for or gives help (help, headset, service)
- `agent`: An AI assistant makes a choice (ai, assistant, spark)
- `robot`: A bot follows a set of rules (bot, automation, machine)

### Messages

- `message`: A chat or comment (chat, reply, bubble)
- `email`: Mail arrives or goes out (mail, envelope, inbox)
- `notification`: Tell someone about a change (alert, bell, reminder)

### Business

- `clock`: Show a wait or time limit (timer, delay, timeout)
- `calendar`: Pick a date or schedule an event (date, day, schedule)
- `money`: Show a cost or payment (cash, price, funds)
- `card`: Pay by credit or debit card (credit, debit, payment)
- `bank`: Money moves through a bank account (finance, transfer, account)
- `cart`: Collect items before checkout (basket, shopping, order)
- `chart`: Compare amounts across groups (bars, graph, data)
- `idea`: Suggest a way to solve a problem (bulb, suggestion, insight)
- `goal`: Show the intended outcome (target, aim, objective)
- `launch`: Open a product to its first users (rocket, start, release)

### Status

- `search`: Look for a match (find, lookup, magnifier)
- `approve`: Give permission to proceed (accept, yes, check)
- `reject`: Turn down a request (deny, no, decline)
- `warning`: Flag a risk before proceeding (caution, danger, alert)
- `question`: Ask for an answer or clarification (ask, unknown, help)
