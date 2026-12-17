# System Design from First Principles

A free, self-paced system design course: **9 stages, 35 topics**. Each topic is derived from first principles and comes with Archify diagrams, real-world use cases, numbers to remember, a self-check quiz and a hands-on lab. It is written to be read on your own, start to finish.

The syllabus follows Arpit Bhayani's *System Design for Beginners*. The material was researched from engineering blogs, classic papers, arXiv, ByteByteGo and Arpit Bhayani's own writing and videos, and every link was checked when it was added.

## The method

Every topic uses the same six phases:

| Phase | Question |
|---|---|
| 0 · Delete first | Can we not build this at all? |
| 1 · Problem essence | What is the real problem, not the symptom? |
| 2 · Challenge assumptions | Which "best practices" are just habits? |
| 3 · Ground truths | What do physics, math and the numbers say? |
| 4 · Reason upward | Start with the simplest design; add one fix per real failure. |
| 5 · Validate | How do we prove it, and what breaks it? |

## Stages

1. **Introduction to System Design**: what system design is, how to approach it, and how to tell a good system
2. **Databases**: relational, isolation levels, scaling, sharding, NoSQL, picking a database
3. **Caching**: fundamentals, populating and scaling caches, caching at every layer
4. **Asynchronous Systems**: message queues, Kafka and streams, real-time pub/sub
5. **Resiliency**: load balancers, circuit breakers, redundancy and recovery, leader election
6. **Essentials at Scale**: Bloom filters, consistent hashing, protocols, blob storage, big data
7. **Consumer Systems**: e-commerce listing, Tinder feed, notifications, Twitter trends
8. **Common Utilities**: URL shortener, rate limiter, abuse masker, web crawler
9. **Critical Systems**: GitHub Gists, fraud detection, recommendation engine

Then come the capstones and a 10-point design rubric.

## Host on GitHub Pages

The built site lives in `docs/` and has no build step on GitHub's side.

1. Push this repository to GitHub.
2. Go to **Settings → Pages → Build and deployment**, set **Source** to *Deploy from a branch*, and select branch `main` and folder **`/docs`**.
3. The site is published at `https://<user>.github.io/<repo>/`. All links are relative, so it works under any sub-path and also when opened locally from disk.

> The repository becomes public content once Pages is enabled. It contains no secrets: only course text, diagrams and static assets.

## Preview locally

Open `docs/index.html` in a browser, or serve it on loopback only:

```bash
python3 -m http.server 8000 --bind 127.0.0.1 --directory docs
```

## Repository layout

```
content/stages/<n>.json        stage overview (question, overview, bridge, stage diagram)
content/topics/<s>-<t>.json    one chapter per topic (schema: CONTENT_SPEC.md)
content/reading-list.json      curated essentials + arXiv papers
diagrams-src/<key>/*.json      Archify diagram sources (validated JSON IR)
work/diagrams/<key>/           rendered diagrams (interactive HTML + light/dark SVG)
research/stage-<n>.md          research briefs: concepts, corrections, verified sources
scripts/build.mjs              static site generator  (content → docs/)
scripts/validate-content.mjs   schema / quality checks
scripts/verify-links.mjs       link checker (YouTube via oEmbed, titles printed)
scripts/diagram.sh             render one Archify diagram + export SVGs
docs/                          the generated site (GitHub Pages root)
legacy/                        the original single-page course, kept for reference
```

## Editing the course

```bash
node scripts/validate-content.mjs              # check all content
node scripts/verify-links.mjs content/topics/*.json
bash scripts/diagram.sh 2-4 shard-router architecture   # re-render a diagram (needs Archify + Chrome)
node scripts/build.mjs                         # regenerate docs/ and this README's reading list
```

Diagrams are made with [Archify](https://github.com/tt-a1i/archify). Set `ARCHIFY_DIR` to your Archify skill folder (the one containing `bin/archify.mjs`) when you re-render diagrams.

## Reading list: blogs and papers

<!-- reading-list:start -->
### Start here

- [Designing Data-Intensive Applications](https://dataintensive.net/) (Martin Kleppmann (book site)). The best single book on how storage, replication, partitioning and streams actually work. Read alongside Stages 2, 4 and 5.
- [Arpit Bhayani: blogs](https://arpitbhayani.me/blogs) (arpitbhayani.me). Deep, first-principles write-ups on databases, caching and internals, written by the author of the syllabus this course follows.
- [Arpit Bhayani on YouTube](https://www.youtube.com/@AsliEngineering) (YouTube). Paper and engineering-blog breakdowns plus system design deep dives.
- [ByteByteGo Newsletter](https://blog.bytebytego.com) (Alex Xu). Visual, weekly explanations of real company architectures.
- [The Amazon Builders' Library](https://aws.amazon.com/builders-library/) (AWS). How Amazon handles timeouts, retries, caching, queues and deployments, written by the engineers who run it.
- [Site Reliability Engineering (free online)](https://sre.google/books/) (Google). SLOs, error budgets, cascading failures and load shedding. The foundation for Stages 1 and 5.
- [The System Design Primer](https://github.com/donnemartin/system-design-primer) (donnemartin · GitHub). A broad, well-organized index of concepts and practice problems.
- [Latency Numbers Every Programmer Should Know](https://gist.github.com/jboner/2841832) (Jeff Dean / Peter Norvig (gist)). The numbers behind every back-of-the-envelope calculation.

### Research papers on arXiv

- [A Critique of ANSI SQL Isolation Levels](https://arxiv.org/abs/cs/0701157) (Stage 2). Shows the ANSI levels are ambiguous; defines lost update, write skew and snapshot isolation.
- [Serializable Snapshot Isolation in PostgreSQL](https://arxiv.org/abs/1208.4179) (Stage 2). How Postgres makes snapshot isolation serializable, and what it costs.
- [TinyLFU: A Highly Efficient Cache Admission Policy](https://arxiv.org/abs/1512.00727) (Stage 3). The admission idea behind Caffeine and modern eviction policies.
- [A Fast, Minimal Memory, Consistent Hash Algorithm (Jump Hash)](https://arxiv.org/abs/1406.2294) (Stage 6). Consistent hashing in a few lines of code and O(1) memory.
- [Consistent Hashing with Bounded Loads](https://arxiv.org/abs/1608.01350) (Stage 6). Caps per-node load on a hash ring; used in production load balancers.
- [A New Generation of Perspective API: Efficient Multilingual Character-level Transformers](https://arxiv.org/abs/2202.11176) (Stage 8). How a production toxicity classifier handles obfuscated, multilingual abuse.
- [Efficient and robust approximate nearest neighbor search using HNSW graphs](https://arxiv.org/abs/1603.09320) (Stage 9). The ANN index behind most vector search and candidate retrieval.
- [Pixie: A System for Recommending 3+ Billion Items to 200+ Million Users in Real-Time](https://arxiv.org/abs/1711.07601) (Stage 9). Pinterest's graph random-walk recommender, which runs in memory on a single machine.
- [Graph Convolutional Neural Networks for Web-Scale Recommender Systems (PinSage)](https://arxiv.org/abs/1806.01973) (Stage 9). Graph neural networks taken to billions of nodes in production.

### Stage 1 · Introduction to System Design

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

### Stage 2 · Databases

- [A Critique of ANSI SQL Isolation Levels](https://arxiv.org/abs/cs/0701157) — Berenson et al. (1995) · the paper that shows why isolation labels are ambiguous; it defines lost update, write skew and SI.
- [Dynamo: Amazon's Highly Available Key-value Store](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) — SOSP 2007 · source of quorums, hinted handoff, vector clocks and the leaderless NoSQL lineage.
- [Bigtable: A Distributed Storage System for Structured Data](https://research.google/pubs/bigtable-a-distributed-storage-system-for-structured-data/) — Google, OSDI 2006 · memtable/SSTable, tablet range partitioning and the wide-column model.
- [Herding elephants: Lessons learned from sharding Postgres at Notion](https://www.notion.so/blog/sharding-postgres-at-notion) — Notion · a concrete shard-key choice, logical vs physical shards and a safe migration playbook.
- [How Figma's Databases Team Lived to Tell the Scale](https://www.figma.com/blog/how-figmas-databases-team-lived-to-tell-the-scale/) — Figma · vertical then horizontal partitioning, colos, a routing proxy and why they rejected NewSQL and NoSQL.
- [How Discord Stores Trillions of Messages](https://discord.com/blog/how-discord-stores-trillions-of-messages) — Discord · LSM/wide-column trade-offs, hot partitions and request coalescing, with hard numbers.
- [Scaling PostgreSQL to power 800 million ChatGPT users](https://openai.com/index/scaling-postgresql/) — OpenAI · how far one primary plus replicas plus pooling actually goes.
- [Why Uber Engineering Switched from Postgres to MySQL](https://www.uber.com/blog/postgres-to-mysql-migration/) — Uber · storage-engine internals (MVCC, indexes, replication) driving operational outcomes.
- [Partitioning GitHub's relational databases to handle scale](https://github.blog/news-insights/company-news/partitioning-githubs-relational-databases-scale/) — GitHub · vertical partitioning with linters and Vitess; 50% load reduction.
- [Online migrations at scale](https://stripe.com/blog/online-migrations) — Stripe · the canonical dual-write → backfill → switch-reads → switch-writes pattern.

### Stage 3 · Caching

- [Scaling Memcache at Facebook](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) — NSDI '13 · the canonical look-aside cache paper: leases, delete-on-write, Gutter, cross-region invalidation.
- [Cache made consistent](https://engineering.fb.com/2022/06/08/core-infra/cache-made-consistent/) — Engineering at Meta · the fill/invalidate race explained and measured, from 6 to 10 nines.
- [How Uber Serves Over 40 Million Reads Per Second from Online Storage Using an Integrated Cache](https://www.uber.com/blog/how-uber-serves-over-40-million-reads-per-second-using-an-integrated-cache/) — Uber Engineering · cache-aside plus CDC plus versioned fills, with cost numbers.
- [Caching challenges and strategies](https://aws.amazon.com/builders-library/caching-challenges-and-strategies/) — AWS Builders' Library · the cache as a dependency, soft/hard TTL, negative caching, coalescing.
- [An Analysis of Facebook Photo Caching](https://sigops.org/s/conferences/sosp/2013/papers/p167-huang.pdf) — SOSP '13 · real hit ratios at browser, edge, origin, and backend layers.
- [A large scale analysis of hundreds of in-memory cache clusters at Twitter](https://www.usenix.org/conference/osdi20/presentation/yang) — OSDI '20 · TTLs, write-heavy caches, and FIFO versus LRU in production.
- [Instant Purge: invalidating cached content in under 150ms](https://blog.cloudflare.com/instant-purge/) — Cloudflare Blog · why CDN invalidation is a distributed-systems problem.
- [TinyLFU: A Highly Efficient Cache Admission Policy](https://arxiv.org/abs/1512.00727) — arXiv · the idea behind Caffeine's eviction and modern admission control.
- [HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Caching) — MDN · the clearest reference for browser and CDN cache headers.

### Stage 4 · Asynchronous Systems

- [Avoiding insurmountable queue backlogs](https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/) — Amazon Builders' Library · the best explanation of why queues can make outages worse, and what to do about it.
- [Designing robust and predictable APIs with idempotency](https://stripe.com/blog/idempotency) — Stripe · why at-least-once requires idempotency keys.
- [Pattern: Transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html) — microservices.io · the canonical fix for dual writes.
- [Building Reliable Reprocessing and Dead Letter Queues with Apache Kafka](https://www.uber.com/blog/reliable-reprocessing/) — Uber · retry-topic ladder + DLQ done right on a log.
- [Kafka: a Distributed Messaging System for Log Processing](https://notes.stephenholiday.com/Kafka.pdf) — NetDB 2011 · the original design rationale (pull model, offsets, page cache).
- [Benchmarking Apache Kafka: 2 Million Writes Per Second](https://engineering.linkedin.com/kafka/benchmarking-apache-kafka-2-million-writes-second-three-cheap-machines) — LinkedIn · real numbers for the replication/throughput trade.
- [Enabling Seamless Kafka Async Queuing with Consumer Proxy](https://www.uber.com/blog/kafka-async-queuing-with-consumer-proxy/) — Uber · head-of-line blocking and partition math in practice.
- [Real-time Messaging](https://slack.engineering/real-time-messaging/) — Slack · a gateway + channel-server architecture you can draw from memory.
- [Uber's Real-Time Push Platform](https://www.uber.com/blog/real-time-push-platform/) — Uber · polling → SSE → gRPC, with sequence-number replay and heartbeats.
- [Thialfi: A Client Notification Service for Internet-Scale Applications](https://research.google/pubs/thialfi-a-client-notification-service-for-internet-scale-applications/) — Google SOSP 2011 · reliable notifications built on "hint + fetch".

### Stage 5 · Resiliency

- [Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) — Amazon Builders' Library · the clearest practitioner guide to timeouts, retry amplification (243×) and jitter
- [Addressing Cascading Failures](https://sre.google/sre-book/addressing-cascading-failures/) — Google SRE book · how overload spreads, and load shedding, deadlines and retry budgets
- [How to do distributed locking](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html) — Martin Kleppmann · zombie leaders, GC pauses and why fencing tokens are mandatory
- [October 21 post-incident analysis](https://github.blog/2018-10-30-oct21-post-incident-analysis/) — GitHub · one incident touching failover, consensus, replicas, backups and RTO
- [Postmortem of database outage of January 31](https://about.gitlab.com/blog/2017/02/10/postmortem-of-database-outage-of-january-31/) — GitLab · the classic "untested backups" story, with real RPO and RTO numbers
- [A Byzantine failure in the real world](https://blog.cloudflare.com/a-byzantine-failure-in-the-real-world/) — Cloudflare · partial partitions breaking Raft elections and database failover
- [In Search of an Understandable Consensus Algorithm (Raft)](https://raft.github.io/raft.pdf) — Ongaro and Ousterhout, USENIX ATC 2014 · leader election, terms and quorums from the source
- [Maglev: A Fast and Reliable Software Network Load Balancer](https://research.google/pubs/maglev-a-fast-and-reliable-software-network-load-balancer/) — Google, NSDI 2016 · how a hyperscaler builds a highly available L4 tier with ECMP and consistent hashing
- [Metastable Failures in Distributed Systems](https://sigops.org/s/conferences/hotos/2021/papers/hotos21-s11-bronson.pdf) — Bronson et al., HotOS 2021 · why retries can keep a system down after the trigger is gone
- [Disaster recovery options in the cloud](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html) — AWS whitepaper · the four DR tiers, from backup/restore to active/active, with RPO/RTO trade-offs

### Stage 6 · Essentials at Scale

- [Dynamo: Amazon's Highly Available Key-value Store](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) — Amazon, SOSP 2007 · consistent hashing, vnodes and preference lists in a production system
- [Consistent Hashing - What It Is and How to Implement It](https://arpitbhayani.me/blogs/consistent-hashing/) — Arpit Bhayani · first-principles build of the ring, matching the course syllabus
- [When Bloom filters don't bloom](https://blog.cloudflare.com/when-bloom-filters-dont-bloom/) — Cloudflare · measured lesson on when the "clever" structure loses to a hash table
- [Network Applications of Bloom Filters: A Survey](https://www.eecs.harvard.edu/~michaelm/postscripts/im2005b.pdf) — Broder & Mitzenmacher · the standard math and the variants in one place
- [Uber's Next Gen Push Platform on gRPC](https://www.uber.com/blog/ubers-next-gen-push-platform-on-grpc/) — Uber · real protocol migration (SSE → gRPC over QUIC) with concrete reasons and results
- [Instant Messaging at LinkedIn: Scaling to Hundreds of Thousands of Persistent Connections on One Machine](https://www.linkedin.com/blog/engineering/archive/instant-messaging-at-linkedin-scaling-to-hundreds-of-thousands-) — LinkedIn · what long-lived connections cost at the OS level
- [Building and operating a pretty big storage system called S3](https://www.allthingsdistributed.com/2023/07/building-and-operating-a-pretty-big-storage-system.html) — Andy Warfield on All Things Distributed · S3 internals: drives, heat and erasure coding from the inside
- [f4: Facebook's Warm BLOB Storage System](https://www.usenix.org/conference/osdi14/technical-sessions/presentation/muralidhar) — Meta, OSDI 2014 · why and how replication gives way to erasure coding for warm data
- [Uber's Big Data Platform: 100+ Petabytes with Minute Latency](https://www.uber.com/blog/uber-big-data-platform/) — Uber · four-generation v0→vN evolution of a data platform
- [MapReduce: Simplified Data Processing on Large Clusters](https://static.googleusercontent.com/media/research.google.com/en//archive/mapreduce-osdi04.pdf) — Google, OSDI 2004 · the paper that defined moving compute to data

### Stage 7 · Consumer-Facing Systems

- [How Tinder Recommends To 75 Million Users with Geosharding](https://blog.bytebytego.com/p/how-tinder-recommends-to-75-million) — ByteByteGo · S2 geoshards, load-balanced shards and consistency in one read.
- [How Instacart Built a Search for Billions of Products](https://blog.bytebytego.com/p/how-instacart-built-a-search-for) — ByteByteGo · why price and stock churn pushed search from ES back to Postgres.
- [How DoorDash’s In-House Search Engine Achieved a 50% Drop in Latency](https://blog.bytebytego.com/p/how-doordashs-in-house-search-engine) — ByteByteGo · segment replication and two-tier indexing for fast-changing catalogs.
- [How we prepare Shopify for BFCM (2025)](https://shopify.engineering/bfcm-readiness-2025) — Shopify Engineering · real flash-sale scale numbers and how to rehearse for them.
- [Air Traffic Controller: Member-First Notifications at LinkedIn](https://engineering.linkedin.com/blog/2018/03/air-traffic-controller--member-first-notifications-at-linkedin) — LinkedIn Engineering · the decision layer (caps, aggregation, channel and timing) done at scale.
- [Uber’s Real-Time Push Platform](https://www.uber.com/blog/real-time-push-platform/) — Uber Engineering · priorities, TTLs, dedup and acks in a push system.
- [Designing robust and predictable APIs with idempotency](https://stripe.com/blog/idempotency) — Stripe · the retry and idempotency-key pattern behind "no duplicate sends".
- [An improved data stream summary: the count-min sketch](https://doi.org/10.1016/j.jalgor.2003.12.001) — J. Algorithms (2005) · the original CMS paper with the ε/δ bounds.
- [Summingbird: A Framework for Integrating Batch and Online MapReduce Computations](http://www.vldb.org/pvldb/vol7/p1441-boykin.pdf) — VLDB 2014 (Twitter) · how Twitter actually ran real-time counts with mergeable sketches.
- [H3: Uber’s Hexagonal Hierarchical Spatial Index](https://www.uber.com/blog/h3/) — Uber Engineering · why cell shape matters for proximity and density.

### Stage 8 · Common Utilities

- [Scaling your API with rate limiters](https://stripe.com/blog/rate-limiters) — Stripe · Four limiters, with the operational rules (dark launch, fail open) that textbooks skip.
- [How we built rate limiting capable of scaling to millions of domains](https://blog.cloudflare.com/counting-things-a-lot-of-different-things/) — Cloudflare · Sliding-window counter math plus measured 0.003% error.
- [How we scaled the GitHub API with a sharded, replicated rate limiter in Redis](https://github.blog/engineering/infrastructure/how-we-scaled-github-api-sharded-replicated-rate-limiter-redis/) — GitHub · Real clock-skew and replica-staleness bugs in a distributed limiter.
- [Ticket Servers: Distributed Unique Primary Keys on the Cheap](https://code.flickr.net/2010/02/08/ticket-servers-distributed-unique-primary-keys-on-the-cheap/) — Flickr · The simplest production ID allocator; the basis for KGS designs.
- [Sharding & IDs at Instagram](https://medium.com/instagram-engineering/sharding-ids-at-instagram-1cf5a71e5a5c) — Instagram Engineering · Snowflake-style bit layout generated inside Postgres.
- [Efficient string matching: an aid to bibliographic search](https://dl.acm.org/doi/10.1145/360825.360855) — Aho & Corasick, CACM 1975 · The automaton behind every fast multi-keyword filter.
- [UTS #39: Unicode Security Mechanisms](https://www.unicode.org/reports/tr39/) — Unicode Consortium · Confusables and skeleton, the missing piece in naive normalization.
- [Mercator: A scalable, extensible web crawler](https://www.cs.cornell.edu/courses/cs685/2002fa/mercator.pdf) — Heydon & Najork · Origin of front/back-queue politeness and the DNS lesson.
- [IRLbot: Scaling to 6 Billion Pages and Beyond](https://irl.cs.tamu.edu/people/hsin-tsang/papers/www2008.pdf) — Lee et al., WWW 2008 · What breaks at billions of pages (dedup cost, spam, traps).
- [Detecting near-duplicates for web crawling](https://research.google/pubs/detecting-near-duplicates-for-web-crawling/) — Google Research · 64-bit SimHash with k = 3 at 8 B-page scale.

### Stage 9 · Critical Systems

- [Building resilience in Spokes](https://github.blog/2016-09-07-building-resilience-in-spokes/): GitHub Blog · how gists and repos get 3 replicas and 2-of-3 synchronous writes.
- [Counting Objects](https://github.blog/2015-09-22-counting-objects/): GitHub Blog · forks via alternates and a shared object pool, and deltas in packfiles.
- [Commits are snapshots, not diffs](https://github.blog/2020-12-17-commits-are-snapshots-not-diffs/): GitHub Blog · the content-addressed object model, plainly explained.
- [How we built it: Stripe Radar](https://stripe.com/blog/how-we-built-it-stripe-radar): Stripe · fraud scoring in under 100 ms with more than 1,000 features, and the architecture evolution.
- [Stripe Radar technical guide: ML for fraud protection](https://stripe.com/guides/primer-on-machine-learning-for-fraud-protection): Stripe · precision/recall, thresholds and policy evaluation for beginners.
- [Project RADAR: Intelligent Early Fraud Detection](https://www.uber.com/blog/project-radar-intelligent-early-fraud-detection/): Uber · anomaly detection, rule mining, humans in the loop, immature labels.
- [Hidden Technical Debt in Machine Learning Systems](https://papers.nips.cc/paper/5656-hidden-technical-debt-in-machine-learning-systems): NeurIPS 2015 · why the ML model is the smallest box in the system.
- [Deep Neural Networks for YouTube Recommendations](https://research.google/pubs/deep-neural-networks-for-youtube-recommendations/): Google Research · the canonical retrieval → ranking funnel paper.
- [Scaling the Instagram Explore recommendations system](https://engineering.fb.com/2023/08/09/ml-applications/scaling-instagram-explore-recommendations-system/): Meta · a modern multi-stage funnel with real stage sizes.
- [System Design for Recommendations and Search](https://eugeneyan.com/writing/system-design-for-discovery/): Eugene Yan · the mental model that ties offline and online together.

<!-- reading-list:end -->

## Credits

The syllabus structure is inspired by Arpit Bhayani's *System Design for Beginners*. Diagrams are rendered with Archify (Apache-2.0). All text in `content/` is original to this course, and the external resources linked belong to their authors.
