# Research brief — Stage 1 · Foundations (Introduction to System Design)

Syllabus anchor: Arpit Bhayani, "System Design for Beginners", Module 1 "Introduction to System Design", with three sessions: "What is system design?", "How to approach System Design?" and "How to understand that you have built a good system?" ([course page](https://arpitbhayani.me/system-design-for-beginners)). Later modules cover databases, caching, async processing, resiliency, essentials at scale, and case studies. Stage 1 should **set up the vocabulary those modules use** without stealing their depth. Mention caches, queues and replicas only as components that a constraint forces into existence. Their mechanics belong to later stages.

Stage-wide legacy issues:
- The stage diagram has a `db → s3` edge that implies the database writes blobs to object storage on the request path. In practice the **app** uploads the blob to S3 (or the client does, via a pre-signed URL) and stores only the object key in the DB. A DB talks to S3 only for backups or WAL archiving (WAL = write-ahead log). Also, "L4 / L7 LB — Terminates TLS": a pure L4 (TCP) balancer forwards encrypted bytes and does not terminate TLS. TLS termination is an L7 feature, or a dedicated TLS listener.
- The legacy "GeoDNS routes users to nearest edge PoP" is one technique. Many CDNs (e.g. Cloudflare) use **anycast** routing instead, so present both.
- The legacy `watch` links all resolve, but most are generic interview-prep videos from small channels. Replace them with the verified list below.

---

## 1.1 What is system design?

### Must-cover concepts
- **Definition:** system design is choosing components, their boundaries, and how data and requests flow between them, so that the system meets functional requirements (what it does) and non-functional requirements (NFRs: how well it does it: latency, throughput, availability, durability, consistency, cost, operability) under real constraints. It is a set of **trade-off decisions**, not a diagram.
- **Every system is built from a small set of primitives:** compute (stateless processes), state (databases, caches, object/blob stores), communication (sync RPC/HTTP, async queues/streams), and the edge (DNS, CDN, load balancer). Stage 1 should name these and say which later stage covers each.
- **Stateless vs stateful** is the most important split. A stateless server keeps nothing between requests that another server could not reproduce, so you can clone it behind a load balancer. State must live somewhere durable and is hard to replicate or partition. Legacy says this, but it needs a worked example: sessions stored in app memory break when the LB routes the user to another box.
- **Vertical vs horizontal scaling.** Vertical means a bigger box: simple, but capped and with one failure domain. Horizontal means more boxes: no hard ceiling, but it brings in the network, partial failure and coordination. Legacy only implies this.
- **Failure domain / single point of failure (SPOF)** and **blast radius**, i.e. how much breaks when one thing fails.
- **HLD vs LLD.** HLD (high-level design) covers components, data flow, storage choice, APIs and protocols. LLD (low-level design) covers classes, modules, concurrency and detailed schemas. Legacy puts "schemas" only under LLD. The core **data model** (entities, access patterns, keys) is an HLD decision because it drives storage choice. LLD refines columns and indexes.
- **Monolith vs microservices as an organisational trade-off,** not a technical maturity ladder. A modular monolith is a valid end state (Shopify). Microservices buy independent deploys and team autonomy, and they cost network calls, partial failures and operational overhead (Segment and Uber both paid that cost).
- **The fallacies of distributed computing.** "The network is reliable", "latency is zero" and the rest explain *why* each new box you add costs you something. Arpit has a post on them.
- **Legacy errors / corrections**
  - "network hops (~0.5 ms) cost 10,000× more than RAM (~100 ns)" is wrong: 0.5 ms ÷ 100 ns = **5,000×**.
  - "S3 — 11-nines durable" is correct for *durability* (S3 is designed for 99.999999999%). Writers must not conflate it with *availability*: S3 Standard is designed for 99.99% availability. Durability means "won't lose it"; availability means "can read it right now".
  - "Redis serves hot reads (80/20 rule)": 80/20 is a heuristic. Real access skew is often Zipf-like and must be measured. Present it as a starting assumption.
  - "Microservices and Kubernetes are required" is rightly dropped, but legacy gives no evidence. Use the Segment, Shopify and Stack Overflow cases below.

### First-principles angle
- **Root problem:** one machine has finite CPU, RAM, disk IOPS (I/O operations per second) and NIC bandwidth, and it fails as a single unit. The essence is to *serve N users within latency L and availability A when any single machine can saturate or die.*
- **Ground truths**
  - Main-memory reference ≈ 100 ns; same-datacenter round trip ≈ 500 µs; disk seek ≈ 10 ms; a CA → Netherlands → CA packet ≈ 150 ms (Jeff Dean's numbers, [gist](https://gist.github.com/jboner/2841832)).
  - Light in fiber travels ≈ 200,000 km/s, so 1,000 km costs ≈ 10 ms of round trip. No engineering removes that. You can only move data closer.
  - Big single boxes are very big. Figma ran its core Postgres on one RDS instance and upgraded r5.12xlarge → r5.24xlarge (96 vCPU, 768 GiB) before splitting. Stack Overflow served 209M HTTP requests/day on 9 web servers (it can run on 1) and 4 SQL Servers.
  - Hardware fails at a steady rate. At fleet scale, "rare" becomes "daily" (Hamilton, LISA 2007: design for failure).
- **v0 → vN**
  - **v0: one process, one box** (app + DB on one VM). Zero network hops. *Breaks:* a deploy or crash means 100% downtime, and CPU contention between app and DB.
  - **v1: split the DB onto its own box.** Each tier can be sized on its own. *Breaks:* the app box saturates on CPU, and it is still a SPOF.
  - **v2: N stateless app servers behind a load balancer.** You get horizontal compute and rolling deploys. *Breaks:* sessions held in memory, and the single DB becomes the bottleneck and the SPOF.
  - **v3: externalise state.** Sessions go to Redis or the DB, reads to a cache or read replicas, blobs to an object store, static files to a CDN. *Breaks:* slow side effects (email, transcoding) inflate p99.
  - **v4: queue the async work,** and later partition the data (Stage 2+). Each step adds a component only when a measured bottleneck forces it.
- **Validate:** every box must map to a named bottleneck or failure mode with a number. Kill a node in a test and watch the error rate. Watch for **hidden state** (local disk uploads, in-memory caches, cron jobs on "server 1").

### Real-world use cases
1. **Stack Overflow, the big-box monolith.** In 2016 it served 209,420,973 HTTP requests/day (66M page loads) from 9 primary IIS web servers, 2 SQL Server clusters and Redis at <2% CPU. It shows that vertical scale plus caching goes very far. [Nick Craver, 2016](https://nickcraver.com/blog/2016/02/17/stack-overflow-the-architecture-2016-edition/)
2. **Figma, vertical first and partition later.** Traffic grew ≈3×/year on one RDS Postgres, reaching 65% CPU at peak. They bought ~1 year of runway with r5.24xlarge, read replicas and PgBouncer, then vertically partitioned tables into separate DBs with ≈30 s of partial impact per move. [Figma blog](https://www.figma.com/blog/how-figma-scaled-to-multiple-databases/)
3. **Segment, microservices back to a monolith.** 140+ per-destination services, 3 full-time engineers just keeping it alive, and 120 divergent shared-library versions. They consolidated into one service and accepted a bigger blast radius in return. [Twilio Segment, 2018](https://segment.com/blog/goodbye-microservices/)
4. **Uber, microservices at org scale.** Two monoliths in 2012–13 grew to ≈2,200 critical microservices. One root-cause hunt crossed ≈50 services and 12 teams. Uber introduced DOMA (Domain-Oriented Microservice Architecture): 70 domains, gateways and 5 layers. It cut onboarding by 25–50%. [Uber blog, 2020](https://www.uber.com/blog/microservice-architecture/)
- Bonus contrast: **Shopify's modular monolith.** Over a decade of work by 1,000+ developers on one Rails codebase. About 6,000 classes were reorganised into components, with boundaries enforced by a tool called Wedge, instead of splitting into services. [Shopify Engineering](https://shopify.engineering/deconstructing-monolith-designing-software-maximizes-developer-productivity)

### Numbers to remember
| Number | Value | Source |
|---|---|---|
| RAM reference vs same-DC RTT | 100 ns vs 500 µs (5,000×) | [Dean/Norvig gist](https://gist.github.com/jboner/2841832) |
| Fiber propagation | ≈ 5 µs/km one way, so ≈ 10 ms RTT per 1,000 km | physics (≈ 2/3 c) |
| One big DB box | 96 vCPU / 768 GiB (r5.24xlarge) carried Figma until ~2020–22 | Figma blog |
| Stack Overflow 2016 | 209M req/day ≈ 2,400 req/s average on 9 web servers | Nick Craver |
| Uber microservice half-life | ≈ 1.5 years (50% churn) | Uber DOMA blog |

### Diagram ideas
1. **`evolution-v0-v4`, type `timeline`** (or a `workflow` with 5 stages). Steps: v0 single VM (app + DB) → v1 app box + DB box → v2 LB + 3 stateless apps + DB → v3 + Redis sessions/cache, read replica, object store, CDN → v4 + queue + workers. Annotate each step with "what broke" (crash = full outage; CPU saturation; sticky sessions; DB read load; slow side effects).
2. **`stateless-vs-stateful`, type `architecture`.** Nodes: Client, Load balancer, App-1/App-2/App-3 (stateless, "clone me"), Session store (Redis), Primary DB, Object store, CDN. Flows: client → LB → any app; apps → Redis/DB; client → CDN → object store (origin). Highlight that the app → object store edge is the blob path, not DB → S3.

### Verified resources
- Videos
  - [How to approach System Design?](https://www.youtube.com/watch?v=1r9bPisYaOQ) — Arpit Bhayani (also covers 1.2)
  - [What are Microservices?](https://www.youtube.com/watch?v=qoAox0FGzRQ) — Arpit Bhayani
  - [Scalability Simply Explained in 10 Minutes](https://www.youtube.com/watch?v=EWS_CIxttVw) — ByteByteGo
  - [System Design Primer ⭐️: How to start with distributed systems?](https://www.youtube.com/watch?v=SqcXvc3ZmRU) — Gaurav Sen (kept from legacy)
  - Optional: [What Are Microservices Really All About? (And When Not To Use It)](https://www.youtube.com/watch?v=lTAcCNbJ7KE) — ByteByteGo; [Prime Video Swaps Microservices for Monolith: 90% Cost Reduction](https://www.youtube.com/watch?v=dV3wAe8HV7Q) — Hussein Nasser
- Blogs and articles
  - [Your Monolith Is Already A Distributed System](https://arpitbhayani.me/blogs/monolith-is-distributed-system) — Arpit Bhayani
  - [Fallacies of Distributed Computing Every Engineer Should Know](https://arpitbhayani.me/blogs/mistaken-beliefs-of-distributed-systems) — Arpit Bhayani
  - [Architectural Patterns for Distributed Systems](https://arpitbhayani.me/blogs/architectures-in-distributed-systems) — Arpit Bhayani (client-server, 3-tier, n-tier, P2P)
  - [Scale from zero to millions of users](https://bytebytego.com/courses/system-design-interview/scale-from-zero-to-millions-of-users) — ByteByteGo (Alex Xu, ch. 1)
  - [Monolith First](https://martinfowler.com/bliki/MonolithFirst.html) — Martin Fowler
  - [The System Design Primer](https://github.com/donnemartin/system-design-primer) — donnemartin
- Papers
  - [On Designing and Deploying Internet-Scale Services](https://www.usenix.org/legacy/event/lisa07/tech/full_papers/hamilton/hamilton.pdf) — James Hamilton, LISA 2007 (design for failure, keep things simple)
  - [Designs, Lessons and Advice from Building Large Distributed Systems](https://www.cs.cornell.edu/projects/ladis2009/talks/dean-keynote-ladis2009.pdf) — Jeff Dean, LADIS 2009 keynote (failure rates per year in a cluster, latency numbers)

---

## 1.2 How to approach System Design?

### Must-cover concepts
- **A repeatable method.** Arpit's structure ([blog](https://arpitbhayani.me/blogs/structure-your-design-interviews)) has these steps:
  1. Clarify the problem, about 3–4 min.
  2. Propose a naive **day-0** solution that doesn't need to scale.
  3. Stress each component against load, crashes and network failure, and re-architect.
  4. Defend the trade-offs in follow-ups.
  5. Go into details (concurrency, transient failures).

  Alex Xu's 4-step framework is equivalent: understand and scope, high-level design, deep dive, wrap up. Teach "start naive, then break it" as the core move. It matches the course's `reasonUpward` spine.
- **Requirements split.** Separate functional requirements (use cases, APIs) from NFRs. Turn each NFR into a number: DAU (daily active users), read:write ratio, payload size, latency target (p99), availability target, consistency need, retention, and regions. Write down **what is out of scope** too.
- **Back-of-the-envelope estimation.** Cover QPS (queries per second) average and peak, storage per year, bandwidth, the RAM needed for a cache, and the number of servers. Round hard (1 day ≈ 10⁵ s). The goal is the **order of magnitude**, because that decides between "fits on one box", "fits in RAM" and "must partition".
- **API and data model first.** List the endpoints and the core entities and access patterns (what is queried by which key) before you pick a database.
- **Identify the bottleneck,** then deep-dive only there. Name the failure modes: node crash, network partition, hot key, thundering herd.
- **Trade-off articulation.** Every choice should be stated as "X buys A, costs B, and I accept B because requirement R". This is what distinguishes strong answers.
- **Legacy errors / corrections**
  - In the latency table, the **"Human Scale" column is inconsistent and mostly wrong.** On the implied scale of 1 ns = 1 s:
    - Disk seek 4–10 ms should be **≈ 1.5–4 months**, not "4–8 months".
    - Same-DC RTT 0.5 ms ≈ **5.8 days**, not "~10 days".
    - NY↔SF 40–60 ms ≈ **1.3–1.9 years**, not "3–4 years".
    - US↔EU 100–150 ms ≈ **3.2–4.8 years**, not "7–10 years".

    The writer should recompute with one stated scale factor.
  - "NVMe SSD Sequential Read (1 MB) 50–100 µs": Dean's 2012 table gives 1 MB sequential from SSD as **1 ms**. Colin Scott's 2020 extrapolation gives ≈ 49 µs. A PCIe 4 NVMe at ≈ 7 GB/s needs ≈ **140 µs** for 1 MB. Present a range (≈ 50 µs – 1 ms depending on generation) and separate **random 4 KB read latency** (≈ 16–150 µs; Dean lists 150 µs) from sequential throughput.
  - "Cross-Country RTT (NY ↔ SF) 40–60 ms": ≈ 41 ms is the **physical floor** (≈ 4,100 km great-circle distance in fiber). Real paths are typically ≈ 60–75 ms.
  - "Peaks are 3–10× average" is a heuristic that varies by product. 2–3× is a common default for consumer apps with a daily cycle. Spiky events (ticket drops, flash sales, a New Year's Eve message burst) can exceed 10×. Tell learners to state the assumption.
  - "80/20 cache = 20% of daily reads in RAM" (Alex Xu's convention) is fine as a convention. Label it so.
  - GiB vs GB: 1 GiB = 1.074 GB. That is irrelevant at envelope precision, so do not let it distract learners. The legacy lab's assertion on it is overkill.

### First-principles angle
- **Root problem:** a design space is effectively infinite, and without numbers you cannot rule anything out. The essence is to *turn vague requirements into constraints that eliminate options*.
- **Ground truths**
  - 1 day = 86,400 s ≈ 10⁵ s, so **1M requests/day ≈ 12 QPS** and 100M/day ≈ 1,160 QPS average.
  - 1 month ≈ 2.6 × 10⁶ s; 1 year ≈ 3.15 × 10⁷ s.
  - Memory, SSD, disk and network latencies span ~8 orders of magnitude ([gist](https://gist.github.com/jboner/2841832); [Colin Scott by-year](https://colin-scott.github.io/personal_website/research/interactive_latency.html)).
  - Storage = writes/day × bytes × retention × replication factor (×3 is typical).
  - Bandwidth = QPS × payload.
  - Little's Law: concurrency = throughput × latency.
- **Worked example (photo app, legacy lab numbers):** 50M DAU × 2 uploads × 2 MB = 200 TB/day of new data. That is ≈ 73 PB/year before replication, so object storage is mandatory. Write rate is 100M/86,400 ≈ 1,160 uploads/s average and ≈ 2.3 GB/s ingress. Reads are 50M × 100 × 1 KB = 5 TB/day of feed metadata at ≈ 58K QPS average. The answer: blob storage and the read path dominate, and the metadata DB is modest.
- **v0 → vN of the *process*:**
  - **v0:** draw boxes immediately. *Breaks:* over-engineering a 50-user tool, or missing that the data is 73 PB.
  - **v1:** clarify requirements. *Breaks:* you have adjectives ("fast", "scalable") but no numbers.
  - **v2:** add envelope math. *Breaks:* you sized for the average and peaks melt the system.
  - **v3:** add peak factor, p99 and failure modes. *Breaks:* you deep-dived everything and ran out of time.
  - **vN:** deep-dive only the dominant bottleneck and state the trade-offs.
- **Validate:** each component in the final diagram traces to a number. Sanity-check results against known systems (Stack Overflow ≈ 2,400 req/s on 9 servers, so 58K QPS needs caching or many servers). Re-run the math with a pessimistic input (10× peak, larger p99 payload) and see what breaks first.

### Real-world use cases
1. **Discord, measure the bottleneck before re-architecting.** 12 Cassandra nodes in 2017 grew to 177 nodes holding trillions of messages, with p99 read latency of 40–125 ms. They moved to 72 ScyllaDB nodes with p99 ≈ 15 ms for reads and 5 ms for inserts, and added request coalescing in front of the database to absorb hot channels. This is a clean "identify the real bottleneck (hot partitions + GC)" story. [Discord blog](https://discord.com/blog/how-discord-stores-trillions-of-messages)
2. **Figma, envelope math as runway planning.** 3×/year growth and 65% peak CPU told them how many months the next tactical fix would buy. [Figma blog](https://www.figma.com/blog/how-figma-scaled-to-multiple-databases/)
3. **Slack, sizing for peaks.** After the holiday low, cold client caches on 4 January 2021 produced a sudden load jump that AWS Transit Gateways could not scale for. Slack attempted to add 1,200 servers in 14 minutes. Lesson: average load does not size infrastructure; the step change does. [Slack Engineering](https://slack.engineering/slacks-outage-on-january-4th-2021/)

### Numbers to remember
| Number | Value | Source |
|---|---|---|
| Seconds per day | 86,400 ≈ 10⁵ | arithmetic |
| 1M req/day | ≈ 12 QPS average | arithmetic |
| Main memory / SSD 4 KB random / disk seek | 100 ns / 150 µs / 10 ms | [Dean gist](https://gist.github.com/jboner/2841832) |
| Read 1 MB sequentially from memory | 250 µs (2012 figure; much faster on modern DDR5) | Dean gist |
| Same-DC RTT / CA→NL→CA | 0.5 ms / 150 ms | Dean gist |
| Peak-to-average | assume 2–3× daily cycle; state it explicitly | heuristic |

### Diagram ideas
1. **`approach-workflow`, type `workflow`.** Clarify FR/NFR (requirements) → Estimate (QPS, storage, bandwidth) → API + data model → Day-0 naive design → Stress test (load, crash, partition) → Deep-dive bottleneck → Trade-offs and wrap-up. Add a feedback edge "numbers invalidate the design → back to day-0".
2. **`latency-ladder`, type `waterfall`** (log-scale bars). Bars: L1 0.5 ns, main memory 100 ns, 1 KB over 1 Gbps 10 µs, SSD 4 KB random 150 µs, same-DC RTT 500 µs, disk seek 10 ms, cross-continent RTT 150 ms. Add a human-scale annotation at one consistent factor (1 ns = 1 s).

### Verified resources
- Videos
  - [How to approach System Design?](https://www.youtube.com/watch?v=1r9bPisYaOQ) — Arpit Bhayani
  - [System Design Interview: A Step-By-Step Guide](https://www.youtube.com/watch?v=i7twT3x5yv8) — ByteByteGo (kept from legacy)
  - [Back-Of-The-Envelope Estimation / Capacity Planning](https://www.youtube.com/watch?v=UC5xf8FbdJc) — ByteByteGo
  - [Latency Numbers Programmer Should Know: Crash Course System Design #1](https://www.youtube.com/watch?v=FqR5vESuKe0) — ByteByteGo
  - Optional (legacy, verified): [5 Tips for System Design Interviews](https://www.youtube.com/watch?v=CtmBGH8MkX4) — Gaurav Sen
- Blogs and articles
  - [Turn System Design Interviews into Discussions](https://arpitbhayani.me/blogs/structure-your-design-interviews) — Arpit Bhayani
  - [A framework for system design interviews](https://bytebytego.com/courses/system-design-interview/a-framework-for-system-design-interviews) — ByteByteGo
  - [Back-of-the-envelope estimation](https://bytebytego.com/courses/system-design-interview/back-of-the-envelope-estimation) — ByteByteGo
  - [EP22: Latency numbers you should know](https://blog.bytebytego.com/p/ep22-latency-numbers-you-should-know) — ByteByteGo newsletter
  - [Numbers Every Programmer Should Know By Year](https://colin-scott.github.io/personal_website/research/interactive_latency.html) — Colin Scott (shows how the numbers drift over time)
- Papers
  - [Designs, Lessons and Advice from Building Large Distributed Systems](https://www.cs.cornell.edu/projects/ladis2009/talks/dean-keynote-ladis2009.pdf) — Jeff Dean (origin of "numbers everyone should know" and of estimation habits)

---

## 1.3 How to understand that you have built a good system?

### Must-cover concepts
- **"Good" is defined relative to requirements.** The usual axes are correctness, latency, throughput, availability, durability, scalability (cost-proportional growth), fault tolerance, operability or observability, security, cost, and simplicity. A system is good when it meets its *stated* targets at acceptable cost and can be changed safely.
- **SLI / SLO / SLA.** An SLI (service level indicator) is a measured ratio, such as good requests ÷ valid requests. An SLO (service level objective) is an internal target on an SLI over a window, e.g. 99.9% over 28 days. An SLA (service level agreement) is an external contract with penalties, usually looser than the SLO. Legacy omits the SLA and its difference from the SLO entirely.
- **Availability measured two ways:** time-based (uptime ÷ total time) and **request-based**. Google prefers request-based: "proportion of successful requests over a one-day window". At 2.5M requests/day, a 99.99% target allows 250 errors ([SRE book, Embracing Risk](https://sre.google/sre-book/embracing-risk/)).
- **Error budget** = 1 − SLO. It is spent by incidents and risky releases, and when it is exhausted, releases are frozen and the team works on reliability. Example from the SRE book: a 99.999% quarterly SLO allows 0.001% failures, so an incident failing 0.0002% of queries burns 20% of the budget. See the [Error Budget Policy](https://sre.google/workbook/error-budget-policy/).
- **Cost of nines:** "an incremental improvement in reliability may cost 100x more than the previous increment". Users on a 99%-reliable phone cannot tell 99.99% from 99.999% (SRE book). So 100% is the wrong target.
- **Percentiles, not averages.** Cover p50, p95, p99 and p99.9. Two rules: you cannot average percentiles across hosts (merge histograms instead), and load generators suffer **coordinated omission** (Gil Tene). Tail amplification under fan-out: P(slow) = 1 − (1 − p)^N.
- **The four golden signals** (latency, traffic, errors, saturation) and the metrics, logs and traces triad. Distributed tracing originated with Google's Dapper. W3C Trace Context standardises the `traceparent` header that propagates trace IDs.
- **Availability math.** Serial dependencies multiply (0.999³ ≈ 99.7%). Redundant replicas combine as 1 − (1 − a)ⁿ (two 99% replicas give 99.99%), *but only if failures are independent*. The "rule of the extra 9": a service's critical dependencies should each be about one nine more available than the service itself ([Calculus of Service Availability](https://queue.acm.org/detail.cfm?id=3096459)).
- **Legacy errors / corrections**
  - "Wire the observability triad (Metrics, Structured Logs, W3C Distributed Traces)": W3C defines **Trace Context**, a propagation header format. It is not a tracing system. Say "distributed traces (propagated via W3C Trace Context / OpenTelemetry)".
  - The legacy solution lumps **CAP/PACELC** under "measuring good". CAP concerns behaviour *during a network partition* (choose consistency or availability). PACELC (Abadi) adds the latency-vs-consistency trade-off *else*, when there is no partition. Both belong to consistency (Stage 2), not to SLO tooling. Mention them at most as one "good means the right trade-off was chosen consciously" example, and link Brewer's 2012 clarification.
  - "Serial dependency availability multiplies (0.99⁵ ≈ 0.951)" is arithmetically right (0.951) but assumes **independent** failures. Correlated failures break the redundancy math badly: a shared region, a shared config push (Cloudflare 2019), or a shared dependency (S3 2017).
  - The 63.4% fan-out figure is correct: 1 − 0.99¹⁰⁰ = 0.634. *The Tail at Scale* uses exactly this example, with a 1-in-100 chance of a 1 s response and fan-out of 100, giving 63% of requests slower than 1 s.
  - The lab's "rolling p99 via reservoir" is fine for one process. Warn that p99s from service A and service B cannot be averaged. Use HDR or log-bucketed histograms.
  - Little's Law (L = λW) is correct but unexplained. Example: 1,000 req/s × 0.2 s = 200 concurrent requests, which sizes thread pools and connection pools.

### First-principles angle
- **Root problem:** "it works on my laptop" or "it seems up" is not evidence. The essence is to *define good as user-perceived numbers, measure them continuously, and use the gap to decide between shipping features and fixing reliability.*
- **Ground truths**
  - 99.9% means 8.76 h/yr (43.8 min/month) of downtime; 99.99% means 52.6 min/yr (4.4 min/month); 99.999% means 5.26 min/yr.
  - Fan-out amplifies tails: 1 − 0.99¹⁰⁰ ≈ 63%.
  - Every added nine costs up to ~100× more than the previous one (SRE book).
  - Amazon's Dynamo paper states SLAs at the **99.9th percentile**, e.g. a 300 ms response for 99.9% of requests at 500 req/s peak. A single Amazon page fans out to 150+ services, so averages hide real customer pain ([Dynamo paper](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf)).
- **v0 → vN**
  - **v0: "is the process running?"** (a ping health check). *Breaks:* the process is up but returning 500s or taking 10 s.
  - **v1: average latency and error count on a dashboard.** *Breaks:* a mean of 50 ms hides a p99 of 2 s that 1 in 100 users, and 63% of fan-out pages, hit.
  - **v2: percentile SLIs per endpoint plus an SLO.** *Breaks:* the team has no agreement on what to do when the target is missed.
  - **v3: error budget policy plus burn-rate alerts.** This gates releases. *Breaks:* you cannot tell *which* hop is slow.
  - **v4: distributed tracing plus structured logs that share a trace ID.** *Breaks:* the monitoring depends on the system it monitors. Slack's dashboards depended on the failing Transit Gateways, and AWS's status dashboard depended on S3. So you also need **independent monitoring** and chaos or game-day tests.
- **Validate:** load-test to the SLO with a coordinated-omission-aware tool, inject faults (kill a node, add 100 ms latency, fill a disk), and check that the SLO and the alerts behave as predicted. The design is broken by correlated failures, global config pushes, and retry storms.

### Real-world use cases
1. **Google SRE, error budgets as policy.** Request-based availability, SLOs owned by product, and a release freeze when the budget is spent. [SRE book: SLOs](https://sre.google/sre-book/service-level-objectives/), [Embracing Risk](https://sre.google/sre-book/embracing-risk/)
2. **Cloudflare, 2 July 2019.** One WAF regex with catastrophic backtracking was pushed globally in seconds and pinned CPU on every core serving HTTP worldwide, causing 27 minutes of 502s. Missing safeguards: a staged rollout, CPU-exhaustion protection (accidentally removed weeks earlier) and performance tests. A strong lesson on *blast radius and correlated failure*. [Cloudflare blog](https://blog.cloudflare.com/details-of-the-cloudflare-outage-on-july-2-2019/)
3. **AWS S3 us-east-1, 28 February 2017.** A playbook command typo removed too many index and placement servers, forcing a full restart that had not been done in years. Recovery took roughly 4 hours. The Service Health Dashboard itself depended on S3. Fixes: tooling minimum-capacity guards and partitioning the index into **cells**. [AWS summary](https://aws.amazon.com/message/41926/)
4. **Slack, 4 January 2021.** Message success fell to 99% against a normal >99.999%, and monitoring lived behind the failing network. This shows why the SLI must be user-centric and the monitoring independent. [Slack Engineering](https://slack.engineering/slacks-outage-on-january-4th-2021/)

### Numbers to remember
| Number | Value | Source |
|---|---|---|
| 99.9 / 99.99 / 99.999% | 8.76 h · 52.6 min · 5.26 min downtime per year | arithmetic; [SRE book](https://sre.google/sre-book/embracing-risk/) |
| Cost per extra nine | up to ~100× the previous increment | SRE book, Embracing Risk |
| Fan-out 100, 1% slow each | 63% of requests slow | [The Tail at Scale](https://research.google/pubs/the-tail-at-scale/) |
| Dynamo SLA style | 300 ms at p99.9 at 500 req/s | [Dynamo paper](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) |
| Little's Law | 1,000 req/s × 200 ms = 200 in flight | L = λW |
| Rule of the extra 9 | critical deps ≈ 10× more available than you | [ACM Queue](https://queue.acm.org/detail.cfm?id=3096459) |

### Diagram ideas
1. **`fanout-tail`, type `sequence`.** A user request reaches a front end, which fans out in parallel to Backend 1…N (N = 100). 99 reply in 10 ms and one replies in 1 s. The front end waits for all, so the user sees 1 s. Caption with 1 − 0.99¹⁰⁰ = 63%. An optional second lane shows a hedged request after p95, sent to a replica.
2. **`slo-error-budget-loop`, type `lifecycle`.** States: Define SLI → Set SLO → Measure → Budget remaining (ship features) / Budget exhausted (freeze, reliability work) → Postmortem → back to Measure. Transitions are labelled with burn rate.

### Verified resources
- Videos
  - [The Art of SLOs (Service Level Objectives)](https://www.youtube.com/watch?v=E3ReKuJ8ewA) — Google Cloud Tech
  - ["How NOT to Measure Latency" by Gil Tene](https://www.youtube.com/watch?v=lJ8ydIuPFeU) — Strange Loop (percentiles, coordinated omission)
  - [Percentile Tail Latency Explained (95%, 99%) Monitor Backend performance with this metric](https://www.youtube.com/watch?v=3JdQOExKtUY) — Hussein Nasser
  - [Design Patterns for High Availability: What gets you 99.999% uptime?](https://www.youtube.com/watch?v=LdvduBxZRLs) — Gaurav Sen
- Blogs and articles
  - [Service Level Objectives (SRE book ch. 4)](https://sre.google/sre-book/service-level-objectives/) — Google
  - [Embracing Risk (SRE book ch. 3)](https://sre.google/sre-book/embracing-risk/) — Google
  - [Implementing SLOs (SRE workbook)](https://sre.google/workbook/implementing-slos/) and [Monitoring Distributed Systems / four golden signals](https://sre.google/sre-book/monitoring-distributed-systems/) — Google
  - [Tail Latency Might Matter More Than You Think](https://brooker.co.za/blog/2021/04/19/latency.html) — Marc Brooker (AWS)
  - [Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) — Amazon Builders' Library
- Papers
  - [The Tail at Scale](https://research.google/pubs/the-tail-at-scale/) — Dean and Barroso, CACM 2013
  - [The Calculus of Service Availability](https://queue.acm.org/detail.cfm?id=3096459) — Treynor et al., ACM Queue 2017 (WARN: bot-blocked domain)
  - [Dapper, a Large-Scale Distributed Systems Tracing Infrastructure](https://research.google/pubs/dapper-a-large-scale-distributed-systems-tracing-infrastructure/) — Google 2010; plus [W3C Trace Context](https://www.w3.org/TR/trace-context/)
  - Context for CAP/PACELC (Stage 2 preview): [CAP Twelve Years Later](https://www.infoq.com/articles/cap-twelve-years-later-how-the-rules-have-changed/) — Brewer; [PACELC](https://www.cs.umd.edu/~abadi/papers/abadi-pacelc.pdf) — Abadi

---

## Stage 1 reading list
- [On Designing and Deploying Internet-Scale Services](https://www.usenix.org/legacy/event/lisa07/tech/full_papers/hamilton/hamilton.pdf) — James Hamilton, LISA 2007 · the original "design for failure" operating manual
- [Latency Numbers Every Programmer Should Know](https://gist.github.com/jboner/2841832) — Jeff Dean / Peter Norvig (gist) · the numbers behind every envelope calculation
- [Scale from zero to millions of users](https://bytebytego.com/courses/system-design-interview/scale-from-zero-to-millions-of-users) — ByteByteGo · the canonical v0 → vN evolution of a web stack
- [Turn System Design Interviews into Discussions](https://arpitbhayani.me/blogs/structure-your-design-interviews) — Arpit Bhayani · the "naive day-0 then break it" approach this course follows
- [Stack Overflow: The Architecture – 2016 Edition](https://nickcraver.com/blog/2016/02/17/stack-overflow-the-architecture-2016-edition/) — Nick Craver · proof of how far a few big boxes plus caching can go
- [Goodbye Microservices](https://segment.com/blog/goodbye-microservices/) — Twilio Segment · the honest cost of splitting too early
- [Embracing Risk](https://sre.google/sre-book/embracing-risk/) — Google SRE book · availability definitions, the cost of nines, error budgets
- [The Tail at Scale](https://research.google/pubs/the-tail-at-scale/) — Dean and Barroso · why p99 and fan-out, not averages, define user experience
- [Dynamo: Amazon's Highly Available Key-value Store](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) — Amazon, SOSP 2007 · SLAs at p99.9 and design driven by requirements (bridges to Stage 2)
- [Summary of the Amazon S3 Service Disruption (us-east-1, 2017)](https://aws.amazon.com/message/41926/) — AWS · blast radius, hidden dependencies, and cells in one postmortem
