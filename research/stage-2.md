# Stage 2 Research Brief: Databases (Storage & Consistency)

Scope: the six topics in `legacy/stage-2.json` (2.1 to 2.6), following the Databases module of Arpit Bhayani's "System Design for Beginners" syllabus. Stage question: *where does data live, and how do we keep it correct and fast as it grows?* Throughline: **one node made durable (WAL, B+Tree), then made safe under concurrency (MVCC and isolation), then copied for reads (replication), then split for writes (sharding), then swapped for engines with different physics (LSM, KV, document, graph), then chosen deliberately.**

Every URL below was checked with `scripts/verify-links.mjs`. YouTube titles are quoted exactly as oEmbed returns them.

## Legacy errors and misleading claims (stage-wide)

| Where | Legacy claim | Correction |
|---|---|---|
| Stage diagram, "Shard Router" | "PgBouncer / Proxy ... routes reads/writes by shard key or LSN freshness" | PgBouncer only pools and multiplexes connections. It does not parse SQL, split reads from writes, route by shard key or track LSN. That job belongs to the application, a driver, or a SQL-aware proxy (Vitess VTGate, Figma's DBProxy, ProxySQL, Citus). Draw the pooler and the router as separate boxes. |
| 2.1 ground truths | "Sequential WAL appends are orders of magnitude faster than random page writes" | True on spinning disks (about 100x). On NVMe SSDs the gap is much smaller. The bigger wins are that the WAL lets the engine **defer and batch** page writes, and lets group commit share one `fsync` across many transactions. Say "much cheaper", and explain why. |
| 2.1 solution | "covering indexes (`INCLUDE`) skip the heap" | In Postgres, an index-only scan still checks the visibility map. It visits the heap for any page not marked all-visible, so it only skips the heap on well-vacuumed tables (PG docs 11.9). In InnoDB, secondary indexes store the primary key, so a "covering" index avoids the second clustered-index lookup. |
| 2.1 assumptions | "modern Postgres handles tens of thousands of TPS" | Fair, but give the real ceiling. OpenAI serves "millions of QPS" of reads from **one** Postgres primary plus about 50 replicas (2025). Writes are the actual limit. |
| 2.2 table | Repeatable Read prevents phantoms "(PG)" | The ANSI standard *permits* phantoms at Repeatable Read. Postgres RR is really Snapshot Isolation. MySQL InnoDB RR is different again: plain SELECTs read a snapshot, but locking reads and UPDATEs see the latest committed rows, and InnoDB **does not detect lost updates** at RR (Hermitage). The table needs a **Lost update** column, and the engine differences should be explicit. |
| 2.2 solution | SSI uses "SIREAD locks detecting rw-antidependency cycles" | SSI aborts on a *dangerous structure*: two consecutive rw-antidependencies with a pivot transaction. It does not search for full cycles, so it has **false positives**. Apps must retry on SQLSTATE `40001` (Ports & Grittner 2012). |
| 2.2 | ANSI levels presented as defined by anomalies | Berenson et al. (1995) showed the ANSI phenomena definitions are ambiguous and incomplete: they omit lost update, read skew, write skew and Snapshot Isolation. Mention this, because it is why "isolation labels lie". |
| 2.3 | "sync for RPO=0" with no qualifier | Synchronous replication to **one** standby gives RPO=0 only while that standby is healthy. If it dies, the primary either blocks writes or silently degrades to async. MySQL semi-sync falls back to async after a timeout. Name both outcomes. |
| 2.3 | Connection-per-process "exhaust RAM far before CPU" | This holds for Postgres (process per connection; Uber struggled past "a few hundred active connections"). MySQL uses threads and handles about 10k connections (Uber post). The general truth is that per-connection memory plus context switches cap useful concurrency at roughly a few times the core count. |
| 2.4 | "Replace blocking 2PC across shards with Sagas" | Sagas give up **isolation**: intermediate states are visible and you must write compensations. The first answer is to **choose a shard key so that transactions stay on one shard** (Figma "colos", Notion workspace, Shopify shop, Slack workspace). Sagas are a last resort. |
| 2.4 | Key salting presented as a free fix | Salting a hot key spreads its writes over N buckets but turns every read of that key into an N-way scatter-gather. It only pays off for write-hot, read-cool keys. |
| 2.5 | "Tune quorums with W + R > N for strong overlap" | Overlap does **not** by itself give linearizability (an operation appearing to take effect at a single instant). Sloppy quorums with hinted handoff, last-write-wins under clock skew, and partially failed writes can all return stale data (DDIA ch. 5; Dynamo paper). Say "makes stale reads less likely", not "strong". |
| 2.5/2.6 | Document DBs have "costly multi-doc txns" | MongoDB has supported multi-document ACID transactions since 4.0 (replica sets) and 4.2 (sharded). They cost more than single-document writes, but they exist. Modeling for single-document atomicity is still the norm. |
| 2.6 | Dual-writing "guarantees drift" | Dual writes *risk* permanent drift on a partial failure. The fixes are the transactional outbox and change data capture (CDC, streaming a database's change log to other systems). "Guarantees" overstates it. |
| All | Watch links to small channels (System Design Lab, Mohit Chhabra, Apex_Imperium) and only the generic System Design Primer as reading | Replace them with the verified Arpit, ByteByteGo, Hussein Nasser and Kleppmann links below, plus primary sources. |

---

## 2.1 Relational databases

**Must-cover concepts**
- Relational model (Codd 1970): data as relations (tables), queried declaratively. The schema is a contract enforced by the database: types, `NOT NULL`, `UNIQUE`, foreign keys, `CHECK`.
- ACID, defined precisely:
  - **Atomicity**: all-or-nothing, implemented with the WAL or undo log.
  - **Consistency**: the app's invariants hold, with the database enforcing only the constraints you declare. Note that "C" in ACID differs from "C" in CAP.
  - **Isolation**: covered in 2.2.
  - **Durability**: the commit returns only after the WAL is `fsync`ed.
- Storage anatomy: fixed-size pages (Postgres 8 KB; InnoDB 16 KB), a buffer pool or page cache, and either a heap table (Postgres) or a clustered index (InnoDB, where rows live in the primary-key B+Tree and secondary indexes store the PK).
- Write-ahead log: log the change, `fsync` it, apply it lazily to pages, then **checkpoint** (flush dirty pages and truncate old WAL). On a crash, **redo** replays the WAL from the last checkpoint. Group commit batches many transactions into one `fsync`.
- B+Tree: high fanout (hundreds of keys per page) gives 3 to 4 levels for billions of rows. Leaves are linked, which makes range scans and `ORDER BY` cheap.
- Indexes:
  - The **leftmost-prefix rule** for composite indexes.
  - Selectivity.
  - Covering and index-only scans.
  - Every index adds write cost (Uber: one update touches all 12 indexes in Postgres).
- Key choice: random UUIDv4 primary keys scatter inserts across pages, causing page splits and cache misses. Monotonic keys (BIGSERIAL, UUIDv7, ULID, Snowflake-style IDs) append to the right edge of the tree.
- Missing in legacy: the query planner and `EXPLAIN`, the N+1 query problem, and normalization vs denormalization.

**First-principles angle**
- Root problem: keep data correct across crashes and concurrent writers, and still answer arbitrary questions quickly.
- Ground truths:
  - Disks write in blocks.
  - A power cut can tear a page mid-write (torn page), which is why Postgres writes full-page images into the WAL.
  - RAM is about 1000x faster than SSD.
  - NVMe random read takes about 100 µs; a RAM reference takes about 100 ns (jboner gist).
- v0: append JSON lines to a file. Reads are O(N), and "update" means rewriting the file.
- v1: keep an in-memory hash index of offsets (the Bitcask idea). Point reads get fast, but there are no range queries and the keys must fit in RAM.
- v2: update pages in place. A crash mid-update corrupts the data.
- v3: add a WAL plus checkpoints. Crash-safe, but every read still scans.
- v4: add B+Tree indexes plus a buffer pool. Each extra index slows writes, and one node's CPU, IOPS and disk become the ceiling, which leads to 2.3.

**Real-world use cases**
- OpenAI ran ChatGPT on a single Postgres primary with about 50 replicas, millions of QPS, p99 in the low double-digit ms, and five nines. They now push write-heavy, shardable workloads to Cosmos DB. https://openai.com/index/scaling-postgresql/
- Uber's 2016 move from Postgres to MySQL explains how storage-engine design leaks into operations: Postgres ctid-based indexes cause write amplification, physical replication is bandwidth-heavy, and replica MVCC conflicts stall replay. https://www.uber.com/blog/postgres-to-mysql-migration/
- Andy Pavlo on Postgres MVCC version chains, bloat and vacuum, as a counterpoint on heap design. https://www.cs.cmu.edu/~pavlo/blog/2023/04/the-part-of-postgresql-we-hate-the-most.html

**Numbers to remember**
- Page size: 8 KB (Postgres), 16 KB (InnoDB). https://www.postgresql.org/docs/current/storage-page-layout.html
- B+Tree depth: fanout of about 500 gives 500^3 = 125M rows at depth 3 and 62.5B rows at depth 4.
- A RAM reference takes about 100 ns, an SSD random read about 16 to 150 µs, and a same-datacenter round trip about 500 µs. https://gist.github.com/jboner/2841832
- Uber: about 25 GB of process memory vs more than 700 GB of page cache on a 768 GB Postgres replica, and roughly 10k concurrent MySQL connections.

**Diagram ideas**
- `sequence`: a COMMIT's path, Client → Executor → Buffer pool (dirty page) → WAL buffer → `fsync` WAL → ACK, then later Checkpointer → data file. A second lane shows crash recovery: WAL replay from the checkpoint.
- `tree`: a three-level B+Tree with root, internal pages and linked leaves. Annotate fanout and the rows reachable per level, and show a range scan walking the leaf links.

**Verified resources**
- Videos:
  - [Why do databases store data in B+ trees?](https://www.youtube.com/watch?v=09E-tVAUqQw) — Arpit Bhayani
  - [How does the database guarantee reliability using write-ahead logging?](https://www.youtube.com/watch?v=wI4hKwl1Cn4) — Arpit Bhayani
  - [How do indexes make databases read faster?](https://www.youtube.com/watch?v=3G293is403I) — Arpit Bhayani
  - [ACID Properties in Databases With Examples](https://www.youtube.com/watch?v=GAe5oB742dw) — ByteByteGo
- Blogs:
  - [Decoding Atomicity - The A in ACID](https://arpitbhayani.me/blogs/atomicity) and [Decoding Durability - The D in ACID](https://arpitbhayani.me/blogs/durability) — arpitbhayani.me
  - [PostgreSQL: Write-Ahead Logging (WAL)](https://www.postgresql.org/docs/current/wal-intro.html) — official docs
  - [Index-Only Scans and Covering Indexes](https://www.postgresql.org/docs/current/indexes-index-only-scans.html) — official docs
  - [Use The Index, Luke](https://use-the-index-luke.com/) — Markus Winand
- Papers:
  - [A Relational Model of Data for Large Shared Data Banks (Codd, 1970)](https://www.seas.upenn.edu/~zives/03f/cis550/codd.pdf)
  - [The Ubiquitous B-Tree (Comer, 1979)](https://dl.acm.org/doi/10.1145/356770.356776) — ACM, bot-blocked (WARN)

---

## 2.2 Database isolation levels

**Must-cover concepts**
- Anomalies, each with a two-transaction timeline:
  - **Dirty read**
  - **Dirty write**
  - **Non-repeatable read / read skew**
  - **Lost update**: two read-modify-write cycles, so one update vanishes.
  - **Phantom**
  - **Write skew**: two transactions read the same condition and write *different* rows (doctors on call; double-booking a room).
- Levels: Read Uncommitted, Read Committed (the Postgres default; each statement takes a new snapshot), Repeatable Read / Snapshot Isolation (one snapshot per transaction), and Serializable (equivalent to *some* serial order).
- Mechanisms:
  - **2PL** (two-phase locking): shared and exclusive locks held until commit, plus predicate or next-key locks against phantoms.
  - **MVCC**: each row version is tagged with the creating and deleting transaction IDs (`xmin`/`xmax` in Postgres; undo log in InnoDB). Readers never block writers.
  - **SSI** (Serializable Snapshot Isolation): optimistic; detects dangerous rw-dependency patterns and aborts one transaction, so the app must retry on `40001`.
- Practical fixes, short of Serializable, for lost update and write skew:
  - Atomic `UPDATE ... SET x = x + 1`
  - `SELECT ... FOR UPDATE`
  - Optimistic version columns (`WHERE version = ?`)
  - Unique or exclusion constraints
  - Materializing the conflict as a lock row
- Engine reality, with Hermitage as proof:
  - Postgres RR prevents lost updates by aborting with a serialization error.
  - MySQL RR does not prevent lost updates.
  - Oracle's "Serializable" is actually SI.
- MVCC cost: long transactions pin old versions, causing bloat. Vacuum has to clean them up, and Postgres has 32-bit transaction-ID wraparound, which Notion feared.

**First-principles angle**
- Root problem: give each transaction the illusion it is alone without serializing everything.
- Ground truths:
  - Real concurrency means interleavings.
  - Any lock held across a network round trip (about 0.5 ms in a datacenter) caps contended throughput at about 2,000 tx/s per hot row.
  - Retries are unavoidable under optimistic schemes.
- v0: one global lock gives correct results with zero concurrency.
- v1: row locks (2PL). Readers block writers, and deadlocks appear.
- v2: MVCC snapshots. Readers stop blocking, but write skew slips through.
- v3: SSI or explicit locks on the invariant. Correct, at the price of aborts and retry loops, and of vacuum or bloat management.

**Real-world use cases**
- Jepsen's analysis of Postgres 12.3 (2020) found two things. Serializable exhibited G2-item anomalies (an anti-dependency cycle) because of a conflict-detection bug, patched in the August 2020 minor release. Repeatable Read is really SI and allows G2-item, which is defensible only under the ambiguous ANSI wording. Isolation bugs exist even in mature engines. https://jepsen.io/analyses/postgresql-12.3
- Jepsen's analysis of Amazon RDS for PostgreSQL 17.4 found that Multi-AZ clusters violate Snapshot Isolation ("Long Fork" anomalies), with the likely cause that the primary and secondaries order transactions differently. This is a managed-service caveat. https://jepsen.io/analyses/amazon-rds-for-postgresql-17.4
- Payments and idempotency: Arpit's idempotency-key design relies on unique constraints and row locks. [Build a robust Payments service using Idempotency Keys](https://www.youtube.com/watch?v=m6DtqSb1BDM)

**Numbers to remember**
- Postgres default isolation: Read Committed. MySQL InnoDB default: Repeatable Read. https://www.postgresql.org/docs/current/transaction-iso.html and https://dev.mysql.com/doc/refman/8.0/en/innodb-transaction-isolation-levels.html
- Postgres transaction IDs are 32-bit (about 4 billion, with wraparound protection at about 2 billion). https://www.postgresql.org/docs/current/routine-vacuuming.html
- Ports & Grittner: SSI performed within a few percent of SI on many benchmarks, and much better than S2PL (strict two-phase locking) under read-heavy load.

**Diagram ideas**
- `sequence`: write skew, with T1 and T2 both running `SELECT count(*) WHERE on_call` → 2, each updating its own row, both committing, and the invariant broken. A second version shows SSI aborting T2 with `40001`.
- `waterfall` or `tree`: the anomaly ladder (dirty read → non-repeatable → phantom → lost update → write skew), with the level that first prevents each one in Postgres vs MySQL.

**Verified resources**
- Videos:
  - [Everything you need to know about Read Uncommitted Isolation Level](https://www.youtube.com/watch?v=AiPGbVjl3JY) — Arpit Bhayani
  - [Understanding Phantom Reads Problem with hands on examples](https://www.youtube.com/watch?v=n_t0IO0mq5Q) — Arpit Bhayani
  - [Serializable vs Repeatable Read Isolation Level - When to use one over the other in Database](https://www.youtube.com/watch?v=KoULlXKK1H8) — Hussein Nasser
  - ["Transactions: myths, surprises and opportunities" by Martin Kleppmann](https://www.youtube.com/watch?v=5ZjhNTM8XU8) — Strange Loop
- Blogs:
  - [Decoding Isolation - The I in ACID](https://arpitbhayani.me/blogs/isolation) — arpitbhayani.me
  - [What are database isolation levels (Episode 8)](https://blog.bytebytego.com/p/what-are-database-isolation-levels) — ByteByteGo
  - [Hermitage](https://github.com/ept/hermitage) — Kleppmann's test suite of anomalies per engine
  - [Consistency models](https://jepsen.io/consistency) — Jepsen
- Papers:
  - [A Critique of ANSI SQL Isolation Levels (Berenson et al., 1995)](https://arxiv.org/abs/cs/0701157)
  - [Serializable Snapshot Isolation in PostgreSQL (Ports & Grittner, VLDB 2012)](https://arxiv.org/abs/1208.4179)

---

## 2.3 Scaling databases

**Must-cover concepts**
- Order of operations:
  1. Fix queries and indexes (`EXPLAIN`, N+1).
  2. Add a cache.
  3. Scale vertically.
  4. Add a connection pooler.
  5. Add read replicas.
  6. Vertically partition by domain.
  7. Only then, shard (2.4).
- Vertical scaling: the cost curve, the instance ceiling (Figma started on "AWS's largest physical instance"), and the single point of failure.
- Replication:
  - **Physical / WAL streaming** (Postgres) vs **logical / row-based binlog** (MySQL; Postgres logical replication).
  - **Sync vs async vs semi-sync**, with RPO (data you can lose) and RTO (time to recover) for each.
- Replication lag and the consistency guarantees it breaks:
  - **Read-your-writes**: fix by pinning to the primary for a while after a write, or by routing with an LSN/GTID watermark (the replica must have replayed at least the client's last-write position).
  - **Monotonic reads**: use sticky replicas.
  - **Consistent prefix**.
- Failover: detection, promotion, fencing of the old primary, and the split-brain risk. Async replication loses unreplicated writes on promotion. GitHub uses orchestrator plus Consul plus GLB.
- Connection pooling: Postgres forks a process per connection. PgBouncer offers session, transaction and statement modes, and transaction mode breaks session state (`SET`, advisory locks, and prepared statements before PgBouncer 1.21). RDS Proxy is the managed equivalent.
- Replicas scale **reads only**. Every replica replays 100% of writes, so the write ceiling is unchanged.

**First-principles angle**
- Root problem: one machine's CPU, IOPS, RAM and connections are finite, and reads usually outnumber writes 10 to 100 times.
- Ground truths:
  - The speed of light: about 1 ms RTT per 100 km of fiber, roughly; cross-US is about 60 to 70 ms. This makes cross-region sync replication expensive.
  - Async replication lag is never zero.
  - A useful active-connection count is roughly 2 to 4 times the CPU core count (brandur).
- v0: one box. CPU saturates on reads.
- v1: a bigger box. Hits the instance ceiling and remains a single point of failure.
- v2: one primary plus replicas. Users see stale reads ("my comment disappeared"), and app connection storms exhaust the primary.
- v3: a pooler plus read-your-writes routing. Write volume and table size still grow and vacuum stalls, which leads to v4.
- v4: vertical partitioning by domain (Figma, GitHub). One huge table can't be split this way, which leads to 2.4.

**Real-world use cases**
- GitHub split `mysql1` into schema domains, enforced by query and transaction linters, and moved tables with Vitess. The result was a 50% load reduction on those hosts, at 1.2M QPS across the tables. https://github.blog/news-insights/company-news/partitioning-githubs-relational-databases-scale/
- OpenAI: a single primary, about 50 replicas, PgBouncer (connection setup dropped from 50 ms to 5 ms), a 5,000-connection limit per instance, and plans for cascading replication. https://openai.com/index/scaling-postgresql/
- Figma's vertical partitioning phase (2022) used about a dozen domain databases. https://www.figma.com/blog/how-figma-scaled-to-multiple-databases/
- GitHub MySQL HA: orchestrator-driven failover and how they avoid split brain. https://github.blog/engineering/infrastructure/mysql-high-availability-at-github/

**Numbers to remember**
- GitHub `mysql1` in 2019: about 950k QPS, of which 900k hit replicas and 50k the primary, a read:write ratio near 18:1.
- Azure Postgres: 5,000 connections per instance; OpenAI pooled connection setup at 50 ms → 5 ms.
- Uber: Postgres struggled beyond "a few hundred" active connections.

**Diagram ideas**
- `architecture`: App fleet → PgBouncer → a read/write router (app or proxy), with writes going to the Primary and reads to Replica 1..N via WAL stream arrows labeled "async, lag Δ". Include a failover controller.
- `sequence`: the read-your-writes bug and its fix. The user posts a comment (primary, LSN 105), refreshes, the read hits a replica at LSN 101 and the comment is missing. With the fix, the router compares LSNs and sends the read to the primary or a caught-up replica.

**Verified resources**
- Videos:
  - [How OpenAI Handles 800 Million ChatGPT Users on a Single PostgreSQL Primary](https://www.youtube.com/watch?v=ubpUjovBMAM) — Arpit Bhayani
  - [How BitBucket reduced master database load by 50% ... Read your Write consistency](https://www.youtube.com/watch?v=sbDVs71wIVk) — Arpit Bhayani
  - [PostgreSQL connection management and per-client process model explained](https://www.youtube.com/watch?v=o7qLKfILuD8) — Arpit Bhayani
  - [7 Must-know Strategies to Scale Your Database](https://www.youtube.com/watch?v=_1IKwnbscQU) — ByteByteGo
- Blogs:
  - [Replication Strategies - Synchronous, Asynchronous, and Semi-Synchronous](https://arpitbhayani.me/blogs/replication-strategies) — arpitbhayani.me
  - [Read-Your-Writes Consistency](https://arpitbhayani.me/blogs/read-your-write-consistency) — arpitbhayani.me
  - [What Happens When a Master or Replica Fails](https://arpitbhayani.me/blogs/handling-outages-master-replica) — arpitbhayani.me (title is the author's; use "primary" in prose)
  - [How to Manage Connections Efficiently in Postgres](https://brandur.org/postgres-connections) — brandur.org
  - [PgBouncer features](https://www.pgbouncer.org/features.html) — official docs (pool modes and what each one breaks)
- Papers:
  - [Amazon Aurora: Design considerations for high throughput cloud-native relational databases (SIGMOD 2017)](https://www.amazon.science/publications/amazon-aurora-design-considerations-for-high-throughput-cloud-native-relational-databases): "the log is the database"; a 4/6 write quorum across 3 AZs.

---

## 2.4 Sharding and partitioning

**Must-cover concepts**
- Vocabulary:
  - **Partitioning**: splitting data. It can happen inside one node (Postgres declarative partitioning gives partition pruning and cheap `DROP PARTITION` archival).
  - **Sharding**: placing partitions on different nodes.
  - **Vertical partitioning**: moving tables or columns apart (by domain).
  - **Horizontal partitioning**: moving rows apart.
- Strategies:
  - **Range**: good for scans, but monotonic keys hot-spot the latest shard.
  - **Hash**: even spread, but range scans become scatter-gather, and `% N` re-sharding moves about (N-1)/N of keys.
  - **Directory / lookup**: flexible, but the directory itself must be highly available.
  - **Logical shards > physical nodes**: Notion uses 480 logical shards on 32 databases, so rebalancing moves whole logical shards. Consistent hashing gets its own topic later.
- Shard key criteria:
  - High cardinality.
  - Even load.
  - Present in the dominant query.
  - Keeps transactions and joins on one shard (tenant, workspace, shop, user).
- Hot keys and celebrities: per-key salting (with its read cost), splitting hot tenants onto dedicated shards (Slack), and request coalescing in front of storage (Discord).
- What you lose:
  - Cross-shard joins, which move into the app.
  - Global unique constraints.
  - Cross-shard ACID, which means 2PC or sagas, or simply avoiding it.
  - Global secondary indexes: **local vs global index** trade-off (local means scatter-gather reads; global means distributed writes).
  - Auto-increment IDs, replaced by Snowflake or Instagram-style IDs that embed the shard ID.
- Re-sharding without downtime (Stripe's pattern):
  1. Dual-write.
  2. Backfill.
  3. Verify with dark reads.
  4. Flip reads.
  5. Flip writes.
  6. Clean up.
  Tooling: Vitess VReplication, Shopify Ghostferry.

**First-principles angle**
- Root problem: every write still lands on one primary; replicas don't help writes, and one node's disk and IOPS are finite.
- Ground truths:
  - Notion's limits were about 60K IOPS, a 500 GB cap per table and 10 TB per database.
  - RDS IOPS ceilings blocked Figma.
  - Cross-shard coordination adds at least one network RTT per participant plus failure modes.
- v0: partition the table on one node by time, giving pruning and archival.
- v1: vertical split by domain. One huge table stays.
- v2: `hash(user_id) % N`. Adding a node moves almost everything, and celebrities create hot shards.
- v3: logical shards mapped to physical nodes via a directory. Rebalancing becomes copying whole shards, but cross-shard queries need a proxy.
- v4: a routing proxy (Vitess, Figma's DBProxy) plus co-located tables ("colos"). The cost is operational complexity and a migration that takes many months.

**Real-world use cases**
- Notion: 480 logical shards (schemas) on 32 Postgres machines, keyed by workspace ID. Triggered by vacuum stalls and fear of TXID wraparound. Audit-log double writes, a 3-day backfill on m5.24xlarge, and a 5-minute cutover. https://www.notion.so/blog/sharding-postgres-at-notion
- Figma: about 100x growth since 2020. Horizontal sharding on RDS Postgres with colos, hashed UserID/FileID/OrgID keys, logical sharding through views first, and a DBProxy written in Go. The first sharded table took about 9 months. CockroachDB, Spanner and NoSQL were rejected as too risky. https://www.figma.com/blog/how-figmas-databases-team-lived-to-tell-the-scale/
- Slack: moved from workspace-sharded multi-primary MySQL to Vitess. 99% of load, 2.3M QPS peak (2M reads, 300k writes), median 2 ms, p99 11 ms, a 3-year migration. https://slack.engineering/scaling-datastores-at-slack-with-vitess/
- Shopify pods: each pod is an isolated set of datastores for a set of shops, routed by "Sorting Hat" in the load balancer. https://shopify.engineering/a-pods-architecture-to-allow-shopify-to-scale. Zero-downtime shop moves with Ghostferry: https://shopify.engineering/mysql-database-shard-balancing-terabyte-scale
- Pinterest: thousands of virtual shards and IDs encoding the shard, using MySQL. https://medium.com/pinterest-engineering/sharding-pinterest-how-we-scaled-our-mysql-fleet-3f341e96ca6f (medium.com, bot-blocked)

**Numbers to remember**
- `% N` re-shard from N to N+1 moves about N/(N+1) of keys (4 → 5 moves 80%).
- Notion: 480 logical shards / 32 hosts = 15 per host. 480 was chosen because it has many divisors, so it splits evenly onto many host counts.
- Slack Vitess: 2.3M QPS, p99 11 ms.
- DynamoDB per-partition cap: 3,000 RCU and 1,000 WCU. https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-design.html

**Diagram ideas**
- `architecture`: App → Routing proxy (shard map: key → logical shard → physical host) → Hosts A to D each holding several logical shards. Show a scatter-gather arrow for a query without a shard key.
- `workflow`: the online re-shard / migration: dual-write → backfill → verify (dark reads) → switch reads → switch writes → retire old.

**Verified resources**
- Videos:
  - [Database Sharding and Partitioning](https://www.youtube.com/watch?v=wXvljefXyEo) — Arpit Bhayani
  - [How GitHub Sharded Their Databases Without Downtime and Broke Their Monolith](https://www.youtube.com/watch?v=Tq1fif3rcnQ) — Arpit Bhayani
  - [Avoid premature Database Sharding](https://www.youtube.com/watch?v=aXD4tWbkoJo) — Hussein Nasser
  - [How Figma built DBProxy for sharding Postgres](https://www.youtube.com/watch?v=P3mV3atVL2Q) — pganalyze
  - Alternative: [What is DATABASE SHARDING?](https://www.youtube.com/watch?v=5faMjKuB9bc) — Gaurav Sen
- Blogs:
  - [Partitioning Strategies for Distributed Databases](https://arpitbhayani.me/blogs/data-partitioning) — arpitbhayani.me
  - [Local vs Global Indexes in Partitioned Databases](https://arpitbhayani.me/blogs/how-indexes-work-on-partitioned-and-sharded-data) — arpitbhayani.me
  - [Vertical partitioning vs horizontal partitioning](https://blog.bytebytego.com/p/vertical-partitioning-vs-horizontal) — ByteByteGo
  - [Online migrations at scale](https://stripe.com/blog/online-migrations) — Stripe
  - [PostgreSQL Table Partitioning](https://www.postgresql.org/docs/current/ddl-partitioning.html) — official docs
- Papers:
  - [Bigtable: A Distributed Storage System for Structured Data (OSDI 2006)](https://research.google/pubs/bigtable-a-distributed-storage-system-for-structured-data/): range partitioning into tablets, with automatic splits.

---

## 2.5 Non-relational databases

**Must-cover concepts**
- "NoSQL" is a family defined by *what it gives up*: joins, a global schema, and multi-row transactions, traded for partitioned scale, flexible schema or a specialized access path.
- Families, with the access pattern each one is built for:
  - **Key-value** (Redis, DynamoDB): get or put by key.
  - **Document** (MongoDB): aggregate-shaped JSON with single-document atomicity.
  - **Wide-column** (Cassandra, ScyllaDB, Bigtable, HBase): a partition key plus a clustering/sort key, with query-first table design.
  - **Graph** (Neo4j, Neptune; Meta TAO): multi-hop traversals.
  - **Search** (Elasticsearch, OpenSearch): inverted index.
  - **Time-series**.
- "Schemaless" really means *schema-on-read*: the schema lives in application code and migrations become your problem.
- LSM-tree engines (Cassandra, RocksDB, LevelDB, ScyllaDB):
  - **Write path**: commit log → memtable → immutable SSTable flush → compaction (size-tiered vs leveled).
  - **Read path**: memtable → SSTables newest first, with Bloom filters to skip files.
  - Deletes are tombstones.
  - Costs: read, write and space amplification. RUM (read/update/memory) trade-off.
- Dynamo-style leaderless replication:
  - N/W/R quorums.
  - Sloppy quorum and hinted handoff.
  - Read repair and anti-entropy with Merkle trees.
  - Vector clocks vs last-write-wins.
  - Why `W + R > N` is not linearizability (see the legacy errors table).
- CAP stated correctly: during a network *partition*, choose consistency or availability. Kleppmann argues CP/AP labels are too coarse, and PACELC adds the latency-vs-consistency trade-off that applies even without partitions.
- Data modeling: design tables per query (Cassandra), single-table design (DynamoDB), and bounded partitions (Discord's time buckets).

**First-principles angle**
- Root problem: B+Tree in-place updates make writes random I/O and a single-node relational design resists horizontal partitioning. Some workloads (huge write ingest, simple key access, graphs, text search) need different physics.
- Ground truths:
  - Sequential writes plus large batches are cheapest on any medium.
  - Immutable files are easy to replicate and cache.
  - RAM is about 10 to 50x pricier per GB than SSD.
  - An inverted index turns a full scan into posting-list intersection.
- v0: Postgres for everything, which works far longer than people think (JSONB, GIN).
- v1: an append-only log plus a hash index (Bitcask). Great writes, but keys must fit in RAM and there are no ranges.
- v2: memtable plus SSTables (LSM). Sorted on disk and ranges work, but reads touch many files.
- v3: Bloom filters plus compaction. Read amplification drops, and compaction now competes for I/O, causing latency spikes (Discord).
- v4: partition plus replicate the LSM across nodes with quorums (Cassandra/Dynamo). Hot partitions and GC pauses become the new problems (Discord moved to ScyllaDB plus request coalescing).

**Real-world use cases**
- Discord, 2017: moved from MongoDB to Cassandra, partitioned by `(channel_id, bucket)`. https://discord.com/blog/how-discord-stores-billions-of-messages
- Discord, 2022: moved to ScyllaDB, cutting 177 Cassandra nodes to 72. p99 historical reads went from 40–125 ms to 15 ms, p99 inserts from 5–70 ms to 5 ms. A Rust migrator ran at 3.2M msgs/s, finishing in 9 days instead of an estimated 3 months. https://discord.com/blog/how-discord-stores-trillions-of-messages
- Meta MyRocks: InnoDB replaced with RocksDB (LSM) under MySQL for space and write efficiency. https://engineering.fb.com/2016/08/31/core-infra/myrocks-a-space-and-write-optimized-mysql-database/
- Meta TAO: a graph-shaped cache and store over sharded MySQL for the social graph. https://www.usenix.org/conference/atc13/technical-sessions/presentation/bronson
- Amazon DynamoDB (USENIX ATC 2022): predictable latency at any scale, partition splits and adaptive capacity. https://www.usenix.org/conference/atc22/presentation/elhemali
- Netflix benchmarked Cassandra at more than 1M writes/s on AWS (2011). https://netflixtechblog.com/benchmarking-cassandra-scalability-on-aws-over-a-million-writes-per-second-39f45f066c9e (bot-blocked, well-known domain)

**Numbers to remember**
- DynamoDB partition: 3,000 RCU and 1,000 WCU per second. One RCU is one strongly consistent read of 4 KB; one WCU is one 1 KB write.
- Discord: 177 → 72 nodes, and p99 read 40–125 ms → 15 ms.
- A Bloom filter with about 10 bits per key gives roughly a 1% false-positive rate (standard result; RocksDB default bits_per_key = 10). https://github.com/facebook/rocksdb/wiki/RocksDB-Overview

**Diagram ideas**
- `dataflow`: the LSM write and read paths. Write: commit log + memtable → flush → L0 SSTables → compaction → L1..Ln. Read: memtable → Bloom filter check → SSTables, newest first.
- `architecture`: a Dynamo-style ring with N=3 replicas, a coordinator, W=2/R=2, a hinted handoff node, and read repair.

**Verified resources**
- Videos:
  - [The Secret Sauce Behind NoSQL: LSM Tree](https://www.youtube.com/watch?v=I6jB0nM9SKU) — ByteByteGo
  - [Amazon DynamoDB - Paper Explained](https://www.youtube.com/watch?v=LnqKfLcszEg) — Arpit Bhayani
  - [Bitcask Explained - A Log-Structured fast KV Store Used By Uber](https://www.youtube.com/watch?v=0WI_tJRUMqM) — Arpit Bhayani
  - [How Discord Migrated Trillions of Messages from Cassandra to ScyllaDB](https://www.youtube.com/watch?v=S2xmFOAUhsk) — ScyllaDB (conference talk)
  - Alternative: [SQL vs NoSQL - Tradeoffs](https://www.youtube.com/watch?v=QzLhb1WBFjQ) — Gaurav Sen
- Blogs:
  - [How Writes Work in Apache Cassandra](https://arpitbhayani.me/blogs/cassandra-writes) — arpitbhayani.me
  - [Bitcask - A Log-Structured fast KV store](https://arpitbhayani.me/blogs/bitcask) — arpitbhayani.me
  - [8 Data Structures That Power Your Databases](https://blog.bytebytego.com/p/8-data-structures-that-power-your) — ByteByteGo
  - [Please stop calling databases CP or AP](https://martin.kleppmann.com/2015/05/11/please-stop-calling-databases-cp-or-ap.html) — Kleppmann
- Papers:
  - [Dynamo: Amazon's Highly Available Key-value Store (SOSP 2007)](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf)
  - [The Log-Structured Merge-Tree (O'Neil et al., 1996)](https://www.cs.umb.edu/~poneil/lsmtree.pdf)
  - [Cassandra: A Decentralized Structured Storage System (LADIS 2009)](https://www.cs.cornell.edu/projects/ladis2009/papers/lakshman-ladis2009.pdf)

---

## 2.6 Picking the right database

**Must-cover concepts**
- Decision inputs, in order:
  1. Access patterns: point lookups, range scans, joins, aggregations, traversals, full-text.
  2. Read:write ratio and peak QPS.
  3. Data size and growth.
  4. Consistency and transaction needs, per entity.
  5. Latency SLO.
  6. Team expertise and operational cost.
  7. Managed-service availability.
- Default: one relational database (Postgres or MySQL) until a *measured* pattern doesn't fit. Figma and OpenAI both stayed on Postgres for years, and Figma explicitly rejected NoSQL and NewSQL on migration risk.
- Polyglot persistence: a single source of truth per entity, with derived stores (cache, search, analytics) fed by **CDC or a transactional outbox**, never by app-level dual writes alone.
- OLTP vs OLAP: row store vs column store. Analytics goes to a warehouse or lakehouse fed by CDC.
- NewSQL / distributed SQL (Spanner, CockroachDB, TiDB, Vitess-on-MySQL): horizontal writes with SQL and transactions. The cost is consensus latency on every write (at least one quorum RTT) and operational novelty.
- Many "NoSQL" products are built on relational engines: Uber Schemaless and LinkedIn Espresso run on MySQL, and Meta TAO sits on sharded MySQL.
- The decision table in legacy is useful. Add a "consistency" column and a "first scaling wall" column.

**First-principles angle**
- Root problem: no single data structure is optimal for every query shape, but every extra store adds a failure mode, a backup and restore path, an on-call rotation and a sync pipeline.
- Ground truths:
  - B+Tree is read-optimized, LSM is write-optimized, an inverted index serves text and a column store serves scans.
  - Two stores without an atomic link will diverge on a partial failure.
- v0: one Postgres.
- v1: add a cache (Redis) for hot reads. This brings stale-cache bugs.
- v2: add search (OpenSearch) via dual write. It drifts after crashes.
- v3: an outbox or CDC (Debezium) feeding search and analytics. You now have consumer lag to monitor.
- v4: move one write-heavy, simply keyed entity to wide-column or KV (OpenAI moved some workloads to Cosmos DB; Discord messages live on ScyllaDB). This brings dual-system ownership and a migration.

**Real-world use cases**
- Uber Schemaless: an append-only, cell-based datastore built on sharded MySQL, chosen over Cassandra and Riak for operational familiarity. https://www.uber.com/blog/schemaless-part-one-mysql-datastore/
- LinkedIn Espresso: a document store on MySQL/InnoDB, with Databus for change capture. https://engineering.linkedin.com/espresso/introducing-espresso-linkedins-hot-new-distributed-document-store
- Stripe DocDB, a document database on MongoDB, reached 99.999% uptime with zero-downtime migrations. https://stripe.com/blog/how-stripes-document-databases-supported-99.999-uptime-with-zero-downtime-data-migrations
- Uber's integrated cache: CacheFront in front of Docstore serves more than 40M reads/s, with CDC-driven invalidation. https://www.uber.com/blog/how-uber-serves-over-40-million-reads-per-second-using-an-integrated-cache/
- Figma explains why it didn't switch to CockroachDB, TiDB, Spanner or NoSQL. https://www.figma.com/blog/how-figmas-databases-team-lived-to-tell-the-scale/

**Numbers to remember**
- A cross-region consensus write costs at least one inter-region RTT (about 60–100 ms US–EU), versus about 1 ms for a write in a single AZ.
- Uber CacheFront: more than 40M reads/s.
- Stripe DocDB: 99.999% uptime. 99.999% availability is about 5.3 minutes of downtime a year.

**Diagram ideas**
- `tree` (decision tree): "Need multi-row ACID and ad-hoc joins?" → RDBMS; "Writes exceed one node and the key is simple?" → wide-column/KV; "Full-text/faceted?" → search index, fed by CDC; "Multi-hop relationships?" → graph; "Scans and aggregates?" → columnar warehouse; "Global writes plus SQL?" → distributed SQL.
- `dataflow`: polyglot with an outbox. App → Postgres (business tables + outbox table, one transaction) → CDC (Debezium) → Kafka → Search index, Cache invalidator, Warehouse.

**Verified resources**
- Videos:
  - [How To Choose The Right Database?](https://www.youtube.com/watch?v=kkeFE6iRfMM) — ByteByteGo
  - [Databases were not designed for this](https://www.youtube.com/watch?v=k5sS6DDh1RE) — Hasgeek TV and Arpit Bhayani
  - [Opening Old Wounds - Why Uber Engineering Switched from Postgres to MySQL](https://www.youtube.com/watch?v=_E43l5EbNI4) — Hussein Nasser
  - [Distributed Systems 8.2: Google's Spanner](https://www.youtube.com/watch?v=oeycOVX70aE) — Martin Kleppmann
- Blogs:
  - [Polyglot Persistence](https://martinfowler.com/bliki/PolyglotPersistence.html) — Martin Fowler
  - [Reliable Microservices Data Exchange With the Outbox Pattern](https://debezium.io/blog/2019/02/19/reliable-microservices-data-exchange-with-the-outbox-pattern/) — Debezium
  - [Choose the right database for metric collecting system](https://blog.bytebytego.com/p/choose-the-right-database-for-metric) — ByteByteGo
  - [CockroachDB Architecture Overview](https://www.cockroachlabs.com/docs/stable/architecture/overview) — official docs
- Papers:
  - [Spanner: Google's Globally-Distributed Database (OSDI 2012)](https://research.google/pubs/spanner-googles-globally-distributed-database-2/)
  - [Amazon DynamoDB: A Scalable, Predictably Performant, and Fully Managed NoSQL Database Service (ATC 2022)](https://www.usenix.org/conference/atc22/presentation/elhemali)

---

## Stage 2 reading list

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
