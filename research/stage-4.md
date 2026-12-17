# Stage 4 Research Brief: Asynchronous Systems (Decoupling & Streams)

Stage question: *How do we keep user APIs fast and reliable when downstream work is slow, bursty, or temporarily offline?*
Topics: 4.1 Message Queues · 4.2 Message Streams and Kafka Essentials · 4.3 Real-time PubSub.
Arc for the writer: 4.1 takes slow work off the request path (queue = buffer + retry + isolation). 4.2 makes the buffer a durable, replayable log that many consumers read independently. 4.3 pushes events all the way to connected users (stateful sockets + fan-out backplane). The thread running through all three is that **delivery is at-least-once, so every consumer has to be idempotent**.

Research date: Dec 2026. Every URL below passed `scripts/verify-links.mjs`.

---

## 4.1 Message Queues

### Must-cover concepts
- **Synchronous coupling and its math.** If checkout calls email, fraud and fulfilment in series and each is 99.9% available, checkout is at most 0.999³ ≈ 99.7% available, and its latency is the sum of theirs. A queue turns "must succeed now" into "must be *recorded* now".
- **What a queue buys you:** (1) load leveling, meaning bursts are absorbed and drained at the consumer's pace; (2) failure isolation, so a downstream outage becomes a backlog rather than errors; (3) independent scaling of producers and workers; (4) retries for free.
- **Point-to-point vs pub/sub.** In a work queue, each message goes to one worker (competing consumers). In pub/sub, each subscriber gets a copy. SNS→SQS fan-out and RabbitMQ exchanges→queues are the common shapes.
- **Message lifecycle (the SQS model, best for teaching):** send → stored redundantly → `ReceiveMessage` hides it for a *visibility timeout* (lease) → worker processes → `DeleteMessage` = ack. If the worker crashes, the lease expires and the message reappears. That is *why* delivery is at-least-once. RabbitMQ does the same thing with per-channel acks and requeue on connection loss.
- **Delivery semantics:** at-most-once (ack before processing, so a crash loses work), at-least-once (ack after processing, so a crash duplicates work), and "exactly-once" processing, which is really *at-least-once + idempotent effect* (dedupe table, unique constraint, or idempotency key). Explain the two-generals intuition: the ack itself can be lost after the side effect has happened.
- **Idempotent consumers.** Store `message_id`/`event_id` in a processed table in the *same transaction* as the side effect, or make the effect naturally idempotent (an upsert, `SET status='paid'` rather than `balance += x`). Stripe keeps idempotency keys for at least 24 h and compares request params on reuse.
- **Retries:** exponential backoff + jitter, a max-receive count, and then a **dead-letter queue (DLQ)** for *poison pills* (messages that fail every time). Separate transient errors (retry) from permanent ones (straight to DLQ). The DLQ needs an owner, an alarm, and a redrive tool, otherwise it is a black hole.
- **Ordering:** standard SQS is best-effort ordered and may duplicate. FIFO SQS orders within a *message group ID* and dedupes over a 5-minute window. Strict global ordering kills parallelism, so order per entity key instead.
- **Backpressure and backlog.** When arrival rate exceeds service rate for long enough, the backlog becomes *insurmountable*: draining it takes longer than the outage did, and every message in it is stale. Monitor **age of oldest message**, not just depth. Mitigations from Amazon: shuffle-sharding queues per tenant, LIFO/drop stale work, separate surge queues, rate-limiting producers.
- **The dual-write problem and Transactional Outbox.** `db.commit(); broker.publish()` loses events if the process dies between the two calls, and publishing first creates phantom events. The fix is to write the domain row and an `outbox` row in **one local transaction**, then have a relay (a poller, or CDC such as Debezium tailing the write-ahead log, WAL) publish it. The relay is at-least-once, so consumers still dedupe. Variant: Brandur's "transactionally staged job drain" in Postgres.
- **DB-as-queue.** Postgres `SELECT … FOR UPDATE SKIP LOCKED` is a legitimate v0 queue for modest load (it is what job libraries like good_job/River/Oban use). It is a good "delete-first" answer.
- **Request/async-reply patterns:** return `202 Accepted` + a job ID, then let the client poll a status endpoint or receive a webhook or push (which links to 4.3).

### Legacy errors and gaps
- **The diagram draws `Kafka → DLQ` as if it were a broker feature. Kafka has no native DLQ.** Dead-lettering in Kafka is a consumer-side pattern (Uber's retry topics + DLQ topic; Kafka Connect's `errors.deadletterqueue.topic.name` for sink connectors only). SQS (redrive policy, `maxReceiveCount`) and RabbitMQ (dead-letter exchanges) do have native DLQs.
- **"Unbounded queue depth exhausts broker disk/RAM and causes OOM crashes" is misleading.** RabbitMQ raises memory and disk alarms and *blocks publishers* (flow control) instead of crashing. SQS has no practical depth limit but caps in-flight messages (~120,000 for standard queues) and deletes messages after the retention period (default 4 days, max 14), so the real failure is **silent expiry and an insurmountable backlog**, not OOM.
- The "<20 ms" delete-first threshold is arbitrary. The real test is whether the caller needs the result to answer the user, and whether the work can tolerate the downstream being down.
- Legacy omits: the visibility-timeout-vs-processing-time trap (if the timeout is shorter than processing, you get duplicate processing; extend it with `ChangeMessageVisibility` heartbeats), FIFO/message-group ordering, the age-of-oldest-message metric, retry storms, and the fact that the outbox relay itself duplicates.
- The legacy resources are weak (an anonymous "agentic-times" video and the System Design Primer only). Replace them with the list below.

### First-principles angle
- **Root problem:** producer and consumer differ in *rate* and *availability*. Any synchronous chain makes the user wait for, and fail with, its slowest and least available member.
- **Ground truths:** a network ack can be lost after the effect has happened, so dedupe cannot be avoided. Little's law (backlog = arrival rate × wait) means 1,000 msg/s with a 10-minute consumer outage leaves 600,000 messages to drain, and at 1,200 msg/s capacity that takes 600,000 / 200 = 50 minutes of catch-up. A disk fsync costs ~0.1–10 ms, which is why brokers batch. The SQS default visibility timeout is 30 s, its maximum is 12 h, and a message is at most 1 MiB.
- **v0 → vN:**
  - v0: do everything inline in the request. *Breaks:* p99 latency and availability multiply, and a Black Friday 10× spike takes down the email provider and checkout with it.
  - v1: in-process background thread / in-memory queue. *Breaks:* a deploy or crash loses every in-flight job, and there is no visibility.
  - v2: DB table as queue with `SKIP LOCKED`. *Breaks:* polling load, table bloat and vacuum pressure at ~1k+ jobs/s, and the queue shares fate with the primary DB.
  - v3: managed broker (SQS/RabbitMQ) with visibility timeout + ack. *Breaks:* crashes after the side effect cause duplicates (double email or charge), a poison pill retries forever, and publish-after-commit loses events.
  - v4: idempotent consumers + backoff/jitter + DLQ + transactional outbox. *Breaks:* a long outage builds a backlog that is too old to be useful, and one noisy tenant starves others. Fix with age alarms, per-tenant queues or shuffle-sharding, and TTL/drop policies.
- **Validate:** kill a worker mid-message and confirm redelivery. Inject a poison pill and confirm it reaches the DLQ after N attempts without blocking others. Replay the same message ID and confirm one side effect. Graph age-of-oldest-message during a simulated outage and compute drain time.

### Real-world use cases
- **Uber: retry topics + DLQ on Kafka** (Driver Injury Protection payments). Retrying in place blocked the partition, so failed messages are republished to a ladder of delayed retry topics and finally a DLQ that supports list, purge and merge-back. — https://www.uber.com/blog/reliable-reprocessing/
- **Stripe: idempotency keys.** The client sends an `Idempotency-Key` (≤ 255 chars, a v4 UUID is recommended). The server saves the first response and replays it on retry, keeps keys ≥ 24 h, and errors if params differ. — https://stripe.com/blog/idempotency and https://docs.stripe.com/api/idempotent_requests
- **Amazon: insurmountable backlogs.** Real AWS lessons on why queues can *lengthen* recovery, and how shuffle-sharding, LIFO and spillover queues help. — https://aws.amazon.com/builders-library/avoiding-insurmountable-queue-backlogs/
- **Shopify: CDC from a sharded monolith** (Debezium + Kafka Connect), the outbox/CDC pattern at scale. — https://shopify.engineering/capturing-every-change-shopify-sharded-monolith
- Supplementary Arpit case study: Razorpay notifications (queues separating API from webhook delivery). — https://www.youtube.com/watch?v=DQwlmTvs6xA

### Numbers to remember
| Number | Value | Source |
|---|---|---|
| SQS default / max visibility timeout | 30 s / 12 h | AWS SQS docs (visibility timeout) |
| SQS retention | default 4 days, max 14 days | AWS SQS message quotas |
| SQS max message size | 1 MiB (raised from 256 KiB in 2025; older articles say 256 KB) | AWS SQS message quotas |
| SQS standard in-flight cap | ≈ 120,000 messages | AWS SQS queue quotas |
| Stripe idempotency key retention / length | ≥ 24 h / ≤ 255 chars | Stripe API docs |
| Serial availability | 0.999³ ≈ 0.997 | arithmetic |
| Backlog drain time | backlog ÷ (capacity − arrival rate) | Little's law worked example above |

### Diagram ideas
1. **sequence**: "Visibility timeout, crash, and redelivery". Lifelines: Producer, Queue, Worker A, Worker B, DB (processed_ids). Flows: send → receive (lease 30 s) by A → A writes side effect → A crashes before delete → lease expires → B receives same msg → B checks processed_ids (hit) → B deletes. Teaches at-least-once and idempotency in one picture.
2. **lifecycle**: "Message lifecycle with retries and DLQ". States: Visible → In-flight (leased) → Deleted (ack) / back to Visible (timeout or nack, receiveCount++) → DeadLettered (receiveCount > maxReceiveCount) → Redriven. Alternative **workflow**: Outbox: API → (one txn) orders + outbox rows → relay/CDC → broker → idempotent consumers.

### Verified resources
- **Videos**
  - [Synchronous and Asynchronous Communication between Microservices](https://www.youtube.com/watch?v=ewUw0sUxHI4) — Arpit Bhayani · when to go async, and the trade-offs.
  - [Build a robust Payments service using Idempotency Keys](https://www.youtube.com/watch?v=m6DtqSb1BDM) — Arpit Bhayani · idempotency from first principles.
  - [What is a Message Queue and When should you use Messaging Queue Systems Like RabbitMQ and Kafka](https://www.youtube.com/watch?v=W4_aGb_MOls) — Hussein Nasser.
  - [What is a MESSAGE QUEUE and Where is it used?](https://www.youtube.com/watch?v=oUJbuFMyBDk) — Gaurav Sen · beginner-friendly intuition.
- **Blogs and articles**
  - [Amazon SQS visibility timeout](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html) and [Using dead-letter queues in Amazon SQS](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html) — AWS docs.
  - [Pattern: Transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html) — microservices.io (Chris Richardson).
  - [Reliable Microservices Data Exchange With the Outbox Pattern](https://debezium.io/blog/2019/02/19/reliable-microservices-data-exchange-with-the-outbox-pattern/) — Debezium.
  - [At most once, at least once, exactly once](https://blog.bytebytego.com/p/at-most-once-at-least-once-exactly) — ByteByteGo.
  - [Implementing Stripe-like Idempotency Keys in Postgres](https://brandur.org/idempotency-keys) and [Transactionally Staged Job Drains in Postgres](https://brandur.org/job-drain) — brandur.org.
  - [Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) — Amazon Builders' Library.
  - [PostgreSQL SELECT … FOR UPDATE / SKIP LOCKED](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE) — Postgres docs (DB-as-queue v0).
- **Papers:** none classic is essential here. Use the Builders' Library articles as the "paper-grade" reading. Optionally, Wormhole (4.3) covers reliable pub-sub.

---

## 4.2 Message Streams and Kafka Essentials

### Must-cover concepts
- **Queue vs log.** A queue *deletes* on ack and tracks per-message state. A log *retains* records by time or size and each consumer group tracks just **one integer per partition** (its committed offset). This is why adding a new consumer costs nothing, and why replay ("reset offset to yesterday") is possible. Kreps: traditional systems keep a queue per consumer, so "adding a consumer doubles your data size", while a log is shared.
- **Anatomy:** topic → partitions (ordered, append-only, immutable) → segments on disk + sparse offset index. Producer chooses the partition: by key hash (default partitioner = murmur2(key) mod numPartitions), or sticky/round-robin when there is no key.
- **Ordering is per partition only.** Same key → same partition → ordered. **Adding partitions remaps keys** (hash mod N changes), so per-key ordering breaks across the change and existing data does not move (Arpit's post). Plan partition count up front.
- **Consumer groups.** Each partition is assigned to exactly one consumer in a group, so active consumers ≤ partitions (classic groups). Rebalancing on join or leave pauses consumption. The cooperative/incremental protocol (KIP-848 in 4.x) reduces stop-the-world pauses. Different groups are independent.
- **Lag** = log-end offset − committed offset. This is *the* health metric, Kafka's equivalent of age-of-oldest-message.
- **Durability knobs:** replication factor (RF=3), the in-sync replica set (ISR), producer `acks=all`, broker `min.insync.replicas=2`, `unclean.leader.election.enable=false`. Know the trade: Kreps' benchmark lost ~45% throughput going from async to sync 3× replication (786,980 → 421,823 rec/s).
- **Why it is fast:** sequential appends, OS page cache (caught-up consumers cause no disk reads), batching + compression (lz4/zstd), and `sendfile` zero-copy. **Caveat: zero-copy is disabled when TLS is on** (Kafka docs).
- **Delivery semantics in Kafka:** commit offset before processing = at-most-once, after = at-least-once. **Exactly-once semantics (EOS)** = idempotent producer (producer ID + sequence numbers dedupe broker-side retries) + transactions (atomic write to output topics *and* offset commit). EOS covers Kafka→Kafka read-process-write. Side effects in external systems still need idempotency or an outbox.
- **Retention and compaction:** time/size retention (default 7 days) vs **log compaction** (keep the latest value per key, giving changelogs and table restoration). Tiered storage moves old segments to object storage.
- **Control plane:** KRaft (a Raft-based metadata quorum, KIP-500) replaced ZooKeeper. **Kafka 4.0 (Mar 2025) is the first release with no ZooKeeper at all.**
- **Queues for Kafka (share groups, KIP-932):** cooperative consumption where many consumers share a partition with per-record acks and delivery counts. Early access in 4.0, preview in 4.1, **production-ready in 4.2 (Feb 2026)**. This changes the classic "partitions cap parallelism" rule.
- **Head-of-line blocking:** one slow or poison message stalls its whole partition, because offsets commit contiguously. Fixes: retry/DLQ topics (Uber), a push proxy with out-of-order ack tracking (Uber Consumer Proxy), share groups, or the parallel-consumer library.
- **When *not* to use Kafka:** a single worker pool, no replay, low volume. SQS/RabbitMQ or Postgres is simpler. Kafka is also not a per-message-TTL or priority queue.
- **Ecosystem awareness (one paragraph):** Kafka Connect/Debezium (CDC), Schema Registry with Avro/Protobuf (Cloudflare moved from JSON to protobuf for compatibility and size), Kafka Streams/Flink, and alternatives such as Pulsar, Redpanda, Kinesis and WarpStream (S3-backed).

### Legacy errors and gaps
- **"Partition count caps consumer-group parallelism" is now incomplete.** It is true for classic consumer groups, but Kafka 4.2's share groups (KIP-932, production-ready Feb 2026) allow more consumers than partitions, and Uber's Consumer Proxy did the same thing from outside the client.
- **"`sendfile()` zero-copy matches network line rate" needs a caveat.** The Kafka docs state that sendfile is *not used when SSL/TLS is enabled*, because TLS libraries run in user space, and most production clusters encrypt in transit.
- **The legacy readings "Consistent Hashing in Kafka" (Medium) are misleading.** Kafka's default partitioner is *hash mod partition count*, not consistent hashing. That is precisely why adding partitions remaps keys. Drop those links.
- "Set `acks=all`" is half the story: the producer has defaulted to `acks=all` + idempotence since Kafka 3.0, but **broker `min.insync.replicas` defaults to 1**. Without raising it to 2, `acks=all` can be acknowledged by a single replica.
- "O(1) multi-consumer reads" is loose. Locating an offset is a binary search over a sparse index, after which reads are sequential. Call it "cheap seek + sequential scan".
- Missing from legacy: KRaft/ZooKeeper removal, rebalancing cost, consumer lag as the key metric, log compaction, key remapping on partition increase, EOS scope, and head-of-line blocking.
- The legacy diagram is fine. Debezium→Kafka is at-least-once (as stated).

### First-principles angle
- **Root problem:** a queue forgets. Once a message is acked it is gone, so a *second* consumer that arrives later, a bug-fix replay, or a rebuild of a derived store (search index, cache, warehouse) is impossible. We want *facts* stored once and read by many at their own pace.
- **Ground truths:** sequential disk/SSD writes run at hundreds of MB/s to GB/s, while random small writes are orders of magnitude slower in ops/s. RAM page cache is far faster again. One partition is one ordered file on one leader, so per-partition throughput is bounded. Uber cites ~10 MB/s per partition (~10K msgs/s at 1 KB), and a 1 s per-message handler gives ~1 msg/s per partition. Consumer offsets are O(groups × partitions) integers, independent of message count.
- **v0 → vN:**
  - v0: a queue (4.1) with a new fan-out queue per consumer. *Breaks:* storage and write cost multiply by the number of consumers, and nothing can be replayed.
  - v1: a single append-only file + per-consumer offsets. *Breaks:* one disk and one machine cap throughput, and losing that disk loses everything.
  - v2: partition the log by key across brokers. *Breaks:* order holds only per partition, a hot key overloads one partition, and changing partition count remaps keys.
  - v3: replicate each partition (RF=3, ISR, acks=all, min.insync=2). *Breaks:* sync replication roughly halves single-producer throughput, and leader elections need a metadata quorum (ZooKeeper → KRaft).
  - v4: consumer groups + committed offsets + idempotent producer/transactions. *Breaks:* a slow or poison message stalls its partition (head-of-line blocking), and parallelism is ≤ partitions. Fix with retry/DLQ topics, share groups, and lag-based autoscaling.
- **Validate:** produce keyed events and assert per-key order; kill a broker with acks=all/min.insync=2 and assert zero loss; reset a second group's offset and replay without touching group A; graph lag during a consumer outage.

### Real-world use cases
- **LinkedIn (Kafka's birthplace):** > 100 clusters, > 4,000 brokers, > 100,000 topics, 7 million partitions, > 7 trillion messages/day (2019). — https://engineering.linkedin.com/blog/2019/apache-kafka-trillion-messages
- **Uber Consumer Proxy:** Kafka grew from ~1M to 12M msgs/s in 5 years. It solves head-of-line blocking (e.g., one slow payment provider delaying others in the same partition) by pushing messages over gRPC and committing out-of-order acks, with a DLQ via error codes. It also gives the clearest partition math. — https://www.uber.com/blog/kafka-async-queuing-with-consumer-proxy/
- **Cloudflare Messagebus:** 14 Kafka clusters, ~330 nodes, > 1 trillion inter-service messages over 8 years (2022), and a separate logging use of > 1 trillion/day. Moved JSON → protobuf for schema compatibility and size. — https://blog.cloudflare.com/using-apache-kafka-to-process-1-trillion-messages/
- **Trello:** moved real-time WebSocket update fan-out from RabbitMQ to Kafka (Arpit's breakdown, which bridges to 4.3). — https://www.youtube.com/watch?v=LJzS6dUV-GE

### Numbers to remember
| Number | Value | Source |
|---|---|---|
| Kreps 2014 benchmark, 3 cheap machines | 2,024,032 rec/s (3 producers, 3× async replication, 100-byte records) | LinkedIn Eng benchmark |
| Single producer, 3× sync replication | 421,823 rec/s (vs 786,980 async) | same |
| End-to-end latency | 2 ms median / 3 ms p99 / 14 ms p99.9 | same |
| Per-partition practical throughput | ~10 MB/s ≈ 10K msgs/s at 1 KB | Uber Consumer Proxy |
| LinkedIn scale | 7 trillion msgs/day, 7M partitions | LinkedIn 2019 |
| Default retention | 7 days (`log.retention.hours=168`) | Kafka docs |
| Kafka 4.0 drops ZooKeeper / 4.2 share groups GA | Mar 2025 / Feb 2026 | Kafka release announcements |
Worked calc for the writer: 50K events/s × 1 KB = 50 MB/s. At ~10 MB/s per partition that needs ≥ 5 partitions for throughput, but consumers at 5 ms/event handle 200 events/s each, so you need 250 consumers, which means ≥ 250 partitions for a classic group (or use share groups). Parallelism, not bytes, usually decides partition count.

### Diagram ideas
1. **architecture**: "Topic, partitions and consumer groups". Producers (key=user_id) → Topic with P0/P1/P2 (each leader + 2 followers on Brokers 1–3, ISR marked) → Group A (3 consumers, one per partition) and Group B (1 consumer reading all 3 at its own offsets). Annotate committed offset and lag per partition.
2. **sequence**: "acks=all write path". Producer → Leader (append to page cache) → Followers fetch → Leader advances high-watermark when ISR ≥ min.insync → ack to Producer → Consumer can read only up to the high-watermark. Alternative **dataflow**: Uber-style retry ladder: main topic → consumer → retry-1 (delay 1 m) → retry-2 (delay 10 m) → DLQ → merge-back.

### Verified resources
- **Videos**
  - [How Kafka Actually Achieves Exactly-Once Semantics](https://www.youtube.com/watch?v=iRhDCIzhm4A) — Arpit Bhayani.
  - [Apache Kafka Fundamentals You Should Know](https://www.youtube.com/watch?v=-RDyEFvnTXI) — ByteByteGo · concise visual overview.
  - [Apache Kafka: a Distributed Messaging System for Log Processing](https://www.youtube.com/watch?v=hNDjd9I_VGA) — Gaurav Sen · walk-through of the original paper.
  - ["Turning the database inside out with Apache Samza"](https://www.youtube.com/watch?v=fU9hR3kiOK0) — Martin Kleppmann, Strange Loop · logs as the source of truth.
  - Optional: [Kafka System Design Deep Dive w/ a Ex-Meta Staff Engineer](https://www.youtube.com/watch?v=DU8o-OTeoCc) — Hello Interview (legacy, verified); [Kafka vs. RabbitMQ vs. Messaging Middleware vs. Pulsar](https://www.youtube.com/watch?v=x4k1XEjNzYQ) — ByteByteGo.
- **Blogs and articles**
  - [When You Increase Kafka Partitions](https://arpitbhayani.me/blogs/kafka-partitions) — arpitbhayani.me · key remapping, ordering, rebalancing.
  - [Benchmarking Apache Kafka: 2 Million Writes Per Second (On Three Cheap Machines)](https://engineering.linkedin.com/kafka/benchmarking-apache-kafka-2-million-writes-second-three-cheap-machines) — Jay Kreps, LinkedIn.
  - [Kafka design docs (persistence, sendfile, replication)](https://kafka.apache.org/42/design/design/) — Apache Kafka.
  - [Exactly-once Semantics is Possible: Here's How Apache Kafka Does it](https://www.confluent.io/blog/exactly-once-semantics-are-possible-heres-how-apache-kafka-does-it/) — Confluent; also [Transactions in Apache Kafka](https://www.confluent.io/blog/transactions-apache-kafka/).
  - [Why is Kafka fast?](https://blog.bytebytego.com/p/why-is-kafka-fast) — ByteByteGo.
  - [Apache Kafka 4.0 release announcement](https://kafka.apache.org/blog/2025/03/18/apache-kafka-4.0.0-release-announcement/) and [4.2.0 announcement](https://kafka.apache.org/blog/2026/02/17/apache-kafka-4.2.0-release-announcement/) — ZooKeeper removal and share groups GA.
- **Papers**
  - [Kafka: a Distributed Messaging System for Log Processing](https://notes.stephenholiday.com/Kafka.pdf) — Kreps, Narkhede, Rao, NetDB 2011 (mirror: [Microsoft Research copy](https://www.microsoft.com/en-us/research/wp-content/uploads/2017/09/Kafka.pdf)).
  - [Building a Replicated Logging System with Apache Kafka](https://www.vldb.org/pvldb/vol8/p1654-wang.pdf) — Wang et al., VLDB 2015 (ISR replication design).
  - [KIP-500: Replace ZooKeeper with a Self-Managed Metadata Quorum](https://cwiki.apache.org/confluence/display/KAFKA/KIP-500%3A+Replace+ZooKeeper+with+a+Self-Managed+Metadata+Quorum) and [KIP-932: Queues for Kafka](https://cwiki.apache.org/confluence/display/KAFKA/KIP-932%3A+Queues+for+Kafka) — design docs.

---

## 4.3 Real-time PubSub

### Must-cover concepts
- **The delivery ladder:** short polling → long polling → **Server-Sent Events (SSE)** (one-way server→client over HTTP, auto-reconnect, `Last-Event-ID` header built in) → **WebSockets** (RFC 6455: HTTP `Upgrade` handshake, then full-duplex frames over one TCP connection) → WebTransport/gRPC streams. Use webhooks for server-to-server. Pick the least powerful option that meets the latency need.
- **Cost of polling:** N clients polling every T seconds costs N/T requests/s even when nothing changes. 1M clients at 5 s is 200K req/s of mostly empty responses. Uber found polling was ~80% of API-gateway requests before building push.
- **Why sockets are hard to scale:** connections are *stateful* and long-lived. Each costs a file descriptor, kernel buffers and app memory (LinkedIn measured ~20 KB per TLS connection on the JVM). Load balancers must support long-lived connections; deploys must *drain* connections, and a reconnect storm (thundering herd) after a deploy or outage needs jittered backoff.
- **Architecture split:** (a) **connection gateway** tier (stateful, holds sockets, knows user→subscriptions); (b) **stateless business services**; (c) a **pub/sub backplane** that routes "event for channel X" to every gateway holding a subscriber of X (Redis Pub/Sub, NATS, Kafka, or a custom channel-server tier like Slack's); (d) optional **presence** service.
- **Fan-out math:** one message in a 10K-member channel with 30% online produces 3,000 socket writes. Big rooms need hierarchical fan-out (channel server → gateways → sockets), batching, or sampling (presence only for visible users, as Slack does).
- **Ephemeral vs durable:** Redis Pub/Sub is **at-most-once**, so a disconnected subscriber loses messages forever. For catch-up you need a durable log with **per-channel sequence numbers**. The client reconnects with "last seq seen", and the server replays the gap (Uber RAMEN) or the client refetches state over REST. Typing indicators are transient and can be lost; chat messages are persisted first, then pushed.
- **Heartbeats and liveness:** ping/pong to detect dead TCP connections on mobile networks (Uber: server heartbeat every 4 s, client reconnects after 7 s of silence). Arpit's heartbeats post explains the general mechanism.
- **Backpressure per client:** each socket gets a bounded outbound buffer. When a slow consumer overflows it, drop, coalesce ("send only latest"), or disconnect, so one slow phone cannot exhaust gateway memory.
- **Redis Cluster nuance:** classic `PUBLISH` is broadcast to *every* node in a cluster, so cluster bus traffic grows with node count. **Sharded Pub/Sub (Redis 7.0, `SPUBLISH`/`SSUBSCRIBE`)** maps channels to hash slots.
- **Browser limit:** SSE over HTTP/1.1 is limited to 6 connections per browser per domain, which multiple tabs exhaust. Over HTTP/2 the limit becomes a negotiated stream count (default 100).
- **Ordering and consistency on the client:** apply events idempotently by ID/sequence, and treat push as a *hint* and REST as the *source of truth* (Thialfi's model: notifications carry only a version, and the client fetches the data).

### Legacy errors and gaps
- **"Each server holds tens of thousands of stateful TCP sockets" understates reality.** LinkedIn holds 100K persistent connections per node in production, after raising fd limits and the JVM heap. The binding limits are memory per connection (~20 KB/TLS conn), fd limits and the accept backlog (default 128), not "sockets" per se.
- **"Durable (Kafka / SNS+SQS) when reconnect replay matters" is imprecise.** SNS+SQS gives durable *per-subscriber-service* queues, not per-end-user replay. Client catch-up needs a per-channel sequence/offset store (Kafka, Redis Streams, DB) plus a "resume from seq" protocol (Uber RAMEN, SSE `Last-Event-ID`).
- Missing from legacy: the Redis Cluster broadcast cost / sharded pub/sub, at-most-once semantics of Redis Pub/Sub (stated in Redis docs), the SSE 6-connection limit, connection draining on deploy and reconnect storms, LB idle timeouts, and the "push is a hint, fetch is truth" pattern.
- The legacy resources (Concept && Coding, System Design Primer) are thin. Replace them with the case studies below. The Gaurav Sen pub/sub video is verified and can stay.

### First-principles angle
- **Root problem:** the server knows about a change before the client does. Pull-based HTTP makes the client guess *when* to ask, which wastes requests when nothing changed and adds latency when something did. Push requires the server to hold a path to every online client, and it must route each event to whichever machine holds that path.
- **Ground truths:** a TCP connection costs a file descriptor plus kernel buffers plus app state (~tens of KB). Mobile networks drop silently, and only heartbeats detect it. Human-perceived "instant" is ~100–200 ms, while Slack's global delivery target is ~500 ms. Polling cost = N/T req/s. Fan-out cost = online subscribers per message × message rate.
- **v0 → vN:**
  - v0: short polling every 5 s. *Breaks:* 1M users means 200K req/s mostly returning "no change", plus 0–5 s latency and battery drain.
  - v1: long polling / SSE on the app servers. *Breaks:* connections pin to one server, so an event produced on server A cannot reach a client on server B.
  - v2: WebSockets/SSE + a Redis Pub/Sub backplane (every server subscribes to the channels its clients need). *Breaks:* at-most-once, so reconnecting clients miss messages, and broadcast cost grows with nodes in Redis Cluster.
  - v3: a dedicated gateway tier + a channel/routing tier (consistent-hashed channel servers, as at Slack) + presence service. Persist before push, use sequence numbers, and replay on reconnect. *Breaks:* huge rooms (100K+ online) overwhelm a single channel process (Discord took 900 ms–2.1 s to publish from a large guild), and deploys cause reconnect storms.
  - v4: hierarchical/partitioned fan-out (Discord Manifold groups sends per remote node), per-client bounded buffers, coalescing, regional gateways with draining, and jittered reconnects.
- **Validate:** load-test connections per node until memory, fd or CPU saturates; kill a gateway and measure reconnect time and missed messages (should be 0 with seq replay); measure p99 end-to-end publish→render latency; simulate a slow client and confirm gateway memory stays bounded.

### Real-world use cases
- **Slack:** a persistent WebSocket per client to regional Gateway Servers. Channel Servers are consistent-hashed (~16M channels per host at peak) and replaced in < 20 s; Presence Servers report only for visible users; global delivery in ~500 ms. — https://slack.engineering/real-time-messaging/
- **Discord:** Elixir/Erlang guild processes fan out to session processes. Large guilds took 900 ms–2.1 s to publish one event, which they fixed with **Manifold** (batch sends per remote node), reaching ~5M concurrent users (2017). — https://discord.com/blog/how-discord-scaled-elixir-to-5-000-000-concurrent-users
- **Uber RAMEN push platform:** replaced polling (~80% of gateway traffic). It started on SSE, then moved to gRPC bidirectional streams for instant acks; 1.5M+ concurrent connections, 250K+ msgs/s, at-least-once with sequence-number resume and 4 s heartbeats. — https://www.uber.com/blog/real-time-push-platform/
- **LinkedIn Instant Messaging:** hit the accept backlog (128), fd limits and JVM heap (~20 KB per TLS connection) on the way to 100K persistent connections per machine (Play/Akka + SSE). — https://engineering.linkedin.com/blog/2016/10/instant-messaging-at-linkedin--scaling-to-hundreds-of-thousands-
- Bonus: **Figma** multiplayer: each document gets its own server process, clients connect over WebSockets, and the server is the authority with last-writer-wins per property (CRDT-inspired, not OT). — https://www.figma.com/blog/how-figmas-multiplayer-technology-works/

### Numbers to remember
| Number | Value | Source |
|---|---|---|
| Persistent connections per node (JVM, TLS) | ~100K, at ~20 KB per TLS conn | LinkedIn IM |
| Default TCP accept backlog | 128 | LinkedIn IM |
| Slack global message delivery | ~500 ms; CS replacement < 20 s | Slack Engineering |
| Uber push scale | 1.5M+ connections, 250K+ msgs/s, 99.99% | Uber RAMEN |
| Polling share before push | ~80% of API gateway requests | Uber RAMEN |
| SSE connection cap without HTTP/2 | 6 per browser per domain | MDN |
| Discord large-guild fan-out before Manifold | 900 ms – 2.1 s per event | Discord blog |
Worked calc: 2M online users, 1 KB/msg, 50K msgs/s published, average fan-out 20 gives 1M socket writes/s ≈ 1 GB/s egress. At 100K conns per gateway you need ≥ 20 gateways for connections alone. Check egress per NIC (~1.25 GB/s at 10 Gbps) and memory (100K × 20 KB = 2 GB just for TLS state).

### Diagram ideas
1. **architecture**: "Gateway + backplane". Clients → (WebSocket/SSE) → Edge LB → Gateway Servers (hold sockets, subscription map) ↔ Pub/Sub backplane / Channel Servers (consistent-hashed by channel_id) ← Stateless API ← Message Store (persist first, assigns seq). Side box: Presence service. Highlight the path for a message from client A (gateway 1) to client B (gateway 2).
2. **sequence**: "Reconnect with sequence-number replay". Client ↔ Gateway: subscribe(channel, last_seq=41) → Gateway reads store for seq > 41 → replays 42–45 → resumes live stream → heartbeat ping/pong every 4 s → missed pongs → client reconnects with jittered backoff and last_seq=45. Alternative **timeline**: the polling → long polling → SSE → WebSocket evolution with the cost and latency of each.

### Verified resources
- **Videos**
  - [Why and how Trello moved away from RabbitMQ to Kafka for their WebSocket-based real-time updates](https://www.youtube.com/watch?v=LJzS6dUV-GE) — Arpit Bhayani.
  - [Everything about HTTP Streaming and how Airbnb leverages it in production](https://www.youtube.com/watch?v=wrURmYwqYb4) — Arpit Bhayani.
  - [WebSockets Crash Course - Handshake, Use-cases, Pros & Cons and more](https://www.youtube.com/watch?v=2Nt-ZrNP22A) and [Scaling Websockets with Redis, HAProxy and Node JS](https://www.youtube.com/watch?v=gzIcGhJC8hA) — Hussein Nasser; also [Server-Sent Events Crash Course](https://www.youtube.com/watch?v=4HlNv1qpZFY).
  - [FAANG System Design Interview: Design A Chat System](https://www.youtube.com/watch?v=okrR1KXNLtA) — ByteByteGo; [What is the Publisher Subscriber Model?](https://www.youtube.com/watch?v=FMhbR_kQeHw) — Gaurav Sen; [Publish-Subscribe Pattern vs Message Queues vs Request Response](https://www.youtube.com/watch?v=DXTHb9TqJOs) — Hussein Nasser.
- **Blogs and articles**
  - [Heartbeats in Distributed Systems](https://arpitbhayani.me/blogs/heartbeats-in-distributed-systems) — arpitbhayani.me.
  - [How Slack Supports Billions of Daily Messages](https://blog.bytebytego.com/p/how-slack-supports-billions-of-daily) — ByteByteGo.
  - [Redis Pub/sub docs (delivery semantics, sharded pub/sub)](https://redis.io/docs/latest/develop/interact/pubsub/) — Redis.
  - [Using server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events) — MDN; [RFC 6455: The WebSocket Protocol](https://datatracker.ietf.org/doc/html/rfc6455) — IETF.
- **Papers**
  - [Thialfi: A Client Notification Service for Internet-Scale Applications](https://research.google/pubs/thialfi-a-client-notification-service-for-internet-scale-applications/) — Google, SOSP 2011 (version-number notifications, "push hint + fetch truth", recovery from state loss).
  - [Wormhole: Reliable Pub-Sub to Support Geo-replicated Internet Services](https://www.usenix.org/conference/nsdi15/technical-sessions/presentation/sharma) — Meta, NSDI 2015 (pub-sub driven off database logs).

---

## Stage 4 reading list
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
