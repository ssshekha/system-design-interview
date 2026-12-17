# Stage 3 Research Brief: Caching (Latency & Read Scaling)

Scope: the three legacy topics 3.1 Understanding Caching, 3.2 Populating and Scaling Caches, and 3.3 Caching at Different Levels of Architecture. They follow Arpit Bhayani's "System Design for Beginners" caching module. Every URL below was checked with `scripts/verify-links.mjs`. Numbers marked "(paper)" or "(post)" come from the linked source. Numbers marked "(rule of thumb)" are industry approximations, so the writer should present them as approximate.

Stage-level framing: Stage 2 made the database correct and durable. Stage 3 asks how to answer repeated reads cheaply, without serving data that stays wrong forever. Run one numeric thread through all three topics, for example a product page at 50k reads/s against a database that handles 5k reads/s comfortably.

---

## Legacy stage-level corrections (apply to all topics)

- **The legacy stage diagram is a misleading linear chain.** It runs Browser → DNS → CDN → API GW → L1 → L2 → DB pool. DNS caches *name resolution*, not content. It is a side lookup made before connecting, not a hop that responses pass through. Draw DNS as a branch off the client.
- **"L2 Redis … across 16,384 CRC16 hash slots"** is true for Redis Cluster: `HASH_SLOT = CRC16(key) mod 16384`, per the Redis cluster spec. However, sharding does **not** fix a single hot key, because one key always lives on one shard. Hot keys need an L1 in-process cache, read replicas, or key splitting.
- **Legacy videos are weak.** "Everything I'd Learn Before a System Design Interview" (chalk by garv, 8.5 h) and the freeCodeCamp "System Design Concepts Course" are generic marathons, not caching material. Replace them with the topic-specific videos below.

---

## 3.1 Understanding Caching

### Must-cover concepts
- **Definition (Arpit's framing):** a cache is anything that saves you an expensive operation, whether that is a disk read, a network hop, or a recomputation. Caches are not only RAM. CDN caches are mostly SSD/disk, and a precomputed `total_posts` column in the users table is also a cache.
- **Why caches work: locality and skew.** *Temporal* locality means a recently used item is likely to be used again. *Spatial* locality means nearby items are likely to be used next. *Popularity skew* (a Zipf-like distribution) means a small set of keys gets most reads. Without skew, a cache smaller than the dataset has a low hit ratio.
- **Hit ratio and effective latency.** `E[latency] = L_cache + (1 − h) × L_backend` for a look-aside cache, because on a miss you pay for the cache lookup *and* the backend call.
- **The working set** is the set of keys touched in a time window. Size the cache to the working set, not to the dataset.
- **Eviction** decides what to discard when the cache is full:
  - FIFO, LRU, LFU, and segmented LRU (SLRU/S4LRU, 2Q).
  - W-TinyLFU (Caffeine), which is an *admission* policy plus eviction.
  - Redis "approximated LRU", which samples keys (`maxmemory-samples`, default 5) instead of keeping a global list.
  - Redis LFU, which uses a probabilistic Morris counter.
- **Expiration (TTL)** sets an upper bound on how stale an entry can be. It is separate from eviction: eviction is about space, TTL is about freshness. Twitter's study found TTL often *defines* the working set.
- **Failure modes on the miss path.** Teach all three with fixes:
  - **Stampede (thundering herd):** a hot key expires and N concurrent misses all hit the database. Fixes: request coalescing (singleflight), leases, probabilistic early refresh (XFetch), and soft TTL with serve-stale.
  - **Penetration:** requests for keys that don't exist always miss. Fixes: negative caching with a short TTL, or a Bloom filter in front. A Bloom filter has false positives, so it only *reduces* database lookups.
  - **Avalanche:** many keys expire together, or the cache fleet restarts. Fixes: TTL jitter, warm-up, serving stale, and rate-limiting the database.
- **Cache as a dependency (AWS Builders' Library).** The system behaves differently on hit and on miss ("modal behavior"). Once the database is sized for a 95% hit ratio, a cold cache becomes an outage. Load-test with the cache disabled.
- **When not to cache:** low read/write ratio, flat popularity, data that must be read-your-writes-exact, or a database that already meets the p99 latency target. Uber suggests caching pays off at reads:writes of roughly 20×–100×.

### Legacy errors and misleading claims
- **"RAM (~100 ns) is ~1,000× faster than NVMe (~100 µs)"** is fine for local memory, but misleading for Redis. A remote cache read costs about 0.2–1 ms, dominated by the network round trip (≈500 µs same-datacenter RTT in the Dean/Norvig table). A remote cache beats a database mainly by skipping query parsing, planning, locking, and disk, not by RAM speed. An in-process L1 is where the ~1,000× applies.
- **The formula `HitRatio × L_cache + (1 − HitRatio) × L_db`** omits the cache lookup paid on every miss. Use `L_cache + (1 − h)·L_db`.
- **The legacy assumes every cache workload is read-heavy with an LRU-friendly pattern.** Twitter's 153-cluster study (OSDI '20) found many clusters are write-heavy, and FIFO performed as well as or better than LRU for many workloads. Facebook's photo study showed that algorithm choice matters most when the cache is small.
- **"Penetration … Bloom filters"** is fine, but say that Bloom filters need rebuilding on deletes, unless you use a counting Bloom filter or a cuckoo filter.

### First-principles angle
- **Root problem:** the same expensive answer is computed or fetched repeatedly, while a cheaper, closer copy could serve it, as long as you accept bounded staleness.
- **Ground truths:**
  - L1 cache 0.5 ns, main memory 100 ns, SSD random read ~16–150 µs, same-datacenter round trip 500 µs, CA↔Netherlands RTT 150 ms (Dean/Norvig latency table).
  - RAM is finite and volatile.
  - Popularity is skewed. Facebook photos: browsers alone served 65.5% of requests (paper).
- **v0: no cache.** The database serves every read, and its buffer pool is already a cache. Breaks when hot reads saturate database CPU or connections (e.g. 50k reads/s against a 5k reads/s database) or the p99 target is missed.
- **v1: an in-process hash map with no bound.** Breaks on out-of-memory and stale data forever.
- **v2: a bounded LRU with TTL.** Memory is safe and staleness is bounded. Breaks because each of 100 app servers holds its own copy (100× database fill load and inconsistency between servers), and a deploy wipes everything.
- **v3: a shared remote cache (Redis/Memcached).** One copy is shared, and it survives deploys. Breaks on stampedes for hot keys, penetration, and the cache becoming a single point of failure.
- **v4: add miss-path defenses.** Coalescing or leases, negative caching, jittered TTLs, soft TTL with serve-stale, circuit breaker to the database, and measured hit ratio with alarms.
- **Validate:** hit ratio per keyspace, database QPS when the cache is flushed (game day), p99 with the cache disabled, and a stampede test (100 concurrent misses must produce 1 database call).

### Real-world use cases
- **Facebook memcache (NSDI '13).** A look-aside, demand-filled cache handling "billions of requests per second" and "trillions of items" (paper). *Leases* solve both stale sets and thundering herds: memcached hands out one token per key every ~10 s, and the paper reports that peak database query rate fell from 17K/s to 1.3K/s. A *Gutter* pool (~1% of servers) takes over for failed servers. The writer should quote those leases/Gutter figures carefully from §3.2 of the paper. https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf
- **Uber CacheFront.** A Redis cache in front of Docstore serving more than 40M reads/s. One 6M RPS use case would have needed about 60K database CPU cores; it used about 3K Redis cores instead, a 20× reduction. Results: P75 latency −75%, P99.9 latency −67%, ~99.9% hit rate. It also uses *negative caching* and an adaptive timeout set near cache P99.99 (post). https://www.uber.com/blog/how-uber-serves-over-40-million-reads-per-second-using-an-integrated-cache/
- **Discord data services.** A Rust layer coalesces concurrent requests for the same row into one database query. Consistent-hash routing by channel ID makes coalescing effective. This is the textbook stampede fix in production (post). https://discord.com/blog/how-discord-stores-trillions-of-messages
- **Cloudflare probabilistic revalidation.** Example from the post: an item requested 10×/s, an origin that handles 1 req/s, and a one-day TTL. On expiry, the stampede overloads the origin. They compare cache locks with lock-free exponential early revalidation (Vattani et al.) (post). https://blog.cloudflare.com/sometimes-i-cache/

### Numbers to remember
- Main memory 100 ns; same-datacenter RTT 500 µs; SSD random 4K read ~150 µs in the classic table. Source: https://gist.github.com/jboner/2841832
- Remote Redis/Memcached GET: ~0.2–1 ms p50 in-region (rule of thumb).
- Hit ratio math: going from 90% to 99% cuts backend load **10×**. Every "nine" of hit ratio matters more than the previous one.
- Facebook photo stack: 65.5% browser, 20.0% edge, 4.6% origin cache, 9.9% backend; edge hit ratio 58.0% (SOSP '13 paper).
- Twitter: 153 cache clusters and 80+ TB of traces; FIFO was often as good as LRU (OSDI '20).
- Redis approximated LRU samples 5 keys by default (Redis eviction docs).

### Diagram ideas
1. **sequence: "Cache-aside read with stampede vs coalescing".** Participants: Client×3, App, Cache, DB. Flow A: three GETs miss and three DB queries run. Flow B: three GETs, one leader fetches, two wait, one DB query runs, then fill and respond to all three.
2. **dataflow: "Where latency goes".** Request → in-process L1 (≈100 ns) → network RTT (≈0.5 ms) → Redis → miss → DB query (parse, plan, buffer pool or disk, ≈1–10 ms). Annotate the effective latency at h = 0.9 and h = 0.99.

### Verified resources
- **Videos**
  - [Caching Pitfalls Every Developer Should Know](https://www.youtube.com/watch?v=wh98s0XhMmQ) — ByteByteGo · stampede, penetration, avalanche, hot keys.
  - [Cache Systems Every Developer Should Know](https://www.youtube.com/watch?v=dGAgxozNWFE) — ByteByteGo · where caches live and the basic patterns.
  - [The Approximated LRU Algorithm | Redis Internals](https://www.youtube.com/watch?v=0kOCyjFKKL4) — Arpit Bhayani · why Redis samples instead of keeping an exact LRU list.
  - [How Redis implements LFU using Morris Counter](https://www.youtube.com/watch?v=q6Q2ou0hCws) — Arpit Bhayani · frequency with 8 bits.
  - Also: [Caching in distributed systems: A friendly introduction](https://www.youtube.com/watch?v=zw7VwIlkPPc) — Gaurav Sen.
- **Blogs and articles**
  - [Caching challenges and strategies](https://aws.amazon.com/builders-library/caching-challenges-and-strategies/) — AWS Builders' Library · soft/hard TTL, negative caching, coalescing, the cache as a dependency.
  - [Implementing LFU in O(1)](https://arpitbhayani.me/blogs/lfu) — Arpit Bhayani.
  - [The 2Q Algorithm - Addressing LRU's Sub-Optimality](https://arpitbhayani.me/blogs/2q-cache) — Arpit Bhayani · scan resistance.
  - [Caffeine Design (W-TinyLFU)](https://github.com/ben-manes/caffeine/wiki/Design) — Caffeine wiki.
  - [Key eviction](https://redis.io/docs/latest/develop/reference/eviction/) — Redis docs.
- **Papers**
  - [TinyLFU: A Highly Efficient Cache Admission Policy](https://arxiv.org/abs/1512.00727) — Einziger, Friedman, Manes (arXiv 1512.00727).
  - [Optimal Probabilistic Cache Stampede Prevention](https://www.vldb.org/pvldb/vol8/p886-vattani.pdf) — Vattani et al., VLDB 2015 (XFetch).
  - [A large scale analysis of hundreds of in-memory cache clusters at Twitter](https://www.usenix.org/conference/osdi20/presentation/yang) — OSDI '20.

---

## 3.2 Populating and Scaling Caches

### Must-cover concepts
- **Population is lazy or eager (Arpit's framing).**
  - *Lazy* (cache-aside or read-through): fill on miss. Simple, and only caches what is read, but the first read is slow.
  - *Eager* (write-through, or proactive push): fill on write or before it is needed. Example: push a celebrity's new post into the cache when it is published, because millions will read it in seconds.
- **The patterns.** Teach the read path and the write path for each:
  - **Cache-aside (look-aside):** the app reads the cache, then on a miss reads the database and fills the cache. On a write, the app writes the database, then *deletes* the key. Facebook deletes instead of sets because deletes are idempotent and avoid write-order races.
  - **Read-through:** the cache library calls a loader on a miss.
  - **Write-through:** the write goes to the cache and the database synchronously.
  - **Write-behind (write-back):** the write goes to the cache and is flushed to the database asynchronously. Loses data on crash unless the cache is durable.
  - **Write-around:** the write goes to the database only, and the cache fills on the next read.
  - **Refresh-ahead:** reload hot keys before TTL.
- **Why "delete then update" and "update then delete" both race.**
  - **Delete → update:** a reader misses between the delete and the DB commit, then refills the *old* value.
  - **Update → delete:** rarer, but still possible. A reader gets the old value from the database, then the writer commits and deletes, and then the reader's late *fill* lands. Meta's TAO example has the same structure (x=42 fill lands after the x=43 invalidation).
  - Staleness lasts until TTL, or forever if there is no TTL.
- **The fixes form a ladder:**
  1. Short TTL as a safety net.
  2. Leases (Facebook) or a version check on fill (Uber: a Redis Lua script writes only if the row timestamp is newer).
  3. Invalidation driven by change data capture (CDC: tail the database binlog/WAL and emit deletes), e.g. Facebook McSqueal and Uber Flux.
  4. Measure staleness continuously (Meta Polaris, Uber Cache Inspector).
- **Scaling the cache tier:**
  - **Replicas** for read throughput and hot keys (they add their own staleness).
  - **Sharding** for capacity: client-side consistent hashing (Memcached, ketama) or server-side slots (Redis Cluster, 16,384 slots via CRC16; `{hash tags}` co-locate keys).
  - **Hot-key handling:** an L1 in front, key splitting (`key#1..key#N`), or replicating hot keys.
  - **Cold-start / warm-up:** Facebook's "cold cluster warmup" fills a new cluster from a warm one. Uber replicates the key stream across regions and refills from the local database.
  - **Failure handling:** a Gutter-style fallback pool, circuit breakers, and timeouts set near cache p99.99 (Uber).
- **Where invalidation must reach:** every replica, every region, and every L1. One logical write fans out into many deletes, which is why CDC plus a bus (Kafka/SQS) appears. Arpit's Atlassian video shows the cost of an SNS+SQS fan-out.

### Legacy errors and misleading claims
- **Write-Through labelled "Strong" consistency is wrong.** Two non-transactional writes (cache plus database) can partially fail, and concurrent writers can apply them in different orders. Write-through gives *read-your-writes on the happy path*, not strong consistency.
- **The legacy contradicts itself.** Its assumptions say update-then-delete does not guarantee consistency, then its solution prescribes update-then-delete as the fix. Teach it as the *best simple default* that still needs a TTL plus leases or versioning (or CDC) to close the race.
- **"Permanent stale reads"** only applies if keys have no TTL. With a TTL, staleness is bounded by the TTL, unless an invalidation is lost *and* the TTL is long. Uber gives an example of a year-old row served for a whole 1-hour TTL window.
- **"Scale horizontally across Redis Cluster's 16,384 slots"** adds capacity but does nothing for a single hot key, and multi-key operations must share a slot.
- **The write-through risk "2× sync write latency"** is better stated as "write latency = cache + DB in series, plus a partial-failure mode".

### First-principles angle
- **Root problem:** two copies of the same data live in two systems with no shared transaction. Any update protocol has a window where they disagree. The design question is how long that window can be, and who can observe it.
- **Ground truths:**
  - No atomic commit spans Redis and MySQL.
  - Network messages can be delayed or reordered.
  - Deletes are idempotent; sets are not order-safe.
  - One shard has finite RAM and NIC bandwidth (e.g. a 25 Gbit/s NIC ≈ 3 GB/s, so a 100 KB hot value caps out at ~30k reads/s on one node).
- **v0: cache-aside with TTL only.** Breaks: staleness equals the full TTL after every write.
- **v1: write DB, then delete key.** Breaks: rare read-fill race, deletes lost on cache-node failure, and stampede after each delete of a hot key.
- **v2: leases or versioned fill, plus coalescing.** Breaks: multiple regions and replicas, and app-driven deletes can't see writes from other services or conditional updates (Uber's case).
- **v3: CDC-driven invalidation (binlog → stream → delete everywhere).** Catches all writers; invalidation within seconds or sub-second (Uber). Breaks: CDC lag or restarts, and the need for measurement.
- **v4: measure** (Polaris, Cache Inspector) plus scale the tier (sharding, replicas, hot-key L1, cross-region warm-up). Only then raise TTLs: Uber raised one table to 24 h once staleness was proven negligible.
- **Validate:** inject the race deterministically (barriers) and assert no stale value survives past X s; measure "N nines of cache writes consistent within M minutes" (Meta's metric).

### Real-world use cases
- **Meta "Cache made consistent".** Explains the fill-versus-invalidation race. TAO serves more than 1 quadrillion queries a day. Polaris measures client-observable inconsistency, which went from 6 nines to 10 nines (99.99999999%) consistent within 5 minutes (post). https://engineering.fb.com/2022/06/08/core-infra/cache-made-consistent/
- **Uber CacheFront.**
  - The first version used cache-aside, CDC via Flux tailing the MySQL binlog, and version-checked writes via a Lua script. It reached 99.99% consistency, and cross-region warming replicates *keys only* (40M post).
  - The second version added write-path invalidation using commit timestamps and tombstones. It peaks at more than 150M rows/s, and Cache Inspector measures staleness (150M post). https://www.uber.com/blog/how-uber-serves-over-150-million-reads/
- **Facebook memcache.**
  - Look-aside with delete-on-write; McSqueal tails the MySQL commit log and broadcasts deletes.
  - Regional pools for rarely-accessed keys; cold-cluster warm-up.
  - Leases fix both stale sets and herds (paper, linked in 3.1).
- **Atlassian (via Arpit).** Cache invalidation over SNS+SQS, and why they moved away from it. A good "fan-out has a cost" story. Video: https://www.youtube.com/watch?v=fJNyTNP71MM
- Optional: **Shopify IdentityCache** is an open-source Rails read-through cache with after-commit expiry. https://github.com/Shopify/identity_cache

### Numbers to remember
- Redis Cluster: 16,384 hash slots, `CRC16(key) mod 16384` (Redis cluster spec).
- Uber: default TTL 5 min; Flux invalidation sub-second; caching worth it at reads:writes ≈ 20–100×; 6M RPS served by ~3K Redis cores versus ~60K DB cores (posts).
- Meta TAO: 10 nines of cache writes consistent within 5 min; more than 1 quadrillion queries/day (post).
- Facebook memcache: lease tokens at most once per ~10 s per key; DB peak 17K/s → 1.3K/s with leases (paper §3.2.1, verify the wording when writing).
- Stampede amplification: one hot key at 10k reads/s and a 50 ms DB fill gives about 500 concurrent DB queries without coalescing, and 1 with it (worked calc).

### Diagram ideas
1. **sequence: "The cache-aside race".** Participants: Reader, Writer, Cache, DB. Reader misses, reads DB (v1). Writer updates DB (v2), then deletes the key. Reader's late SET(v1) lands, leaving the cache stale. Second panel or note: a lease or version check rejects the stale SET.
2. **architecture: "CDC-driven invalidation".** App → DB (primary) → binlog → CDC tailer (Flux/Debezium) → stream (Kafka) → invalidator → Redis shards in region A and region B, plus L1 purge. A side path, App → Redis (read, fill with version), and a Cache Inspector reading the same stream.

### Verified resources
- **Videos**
  - [Cache Invalidation using SNS + SQS at Atlassian and then they moved away!](https://www.youtube.com/watch?v=fJNyTNP71MM) — Arpit Bhayani.
  - [How PayPal Beat the Thundering Herd Problem and Fixed Their Architecture](https://www.youtube.com/watch?v=pFBCgFzS2W8) — Arpit Bhayani.
  - [NSDI '13 - Scaling Memcache at Facebook](https://www.youtube.com/watch?v=m4_7W4XzRgk) — USENIX (original talk).
  - [Lecture 16: Cache Consistency: Memcached at Facebook](https://www.youtube.com/watch?v=Myp8z0ybdzM) — MIT 6.824 (Robert Morris).
  - Also: [What are Distributed CACHES and how do they manage DATA CONSISTENCY?](https://www.youtube.com/watch?v=U3RkDLtS7uY) — Gaurav Sen; [Basic Caching Techniques Explained](https://www.youtube.com/watch?v=ccemOqDrc2I) — Hussein Nasser.
- **Blogs and articles**
  - [Cache made consistent](https://engineering.fb.com/2022/06/08/core-infra/cache-made-consistent/) — Engineering at Meta.
  - [How Uber Serves Over 40 Million Reads Per Second … Integrated Cache](https://www.uber.com/blog/how-uber-serves-over-40-million-reads-per-second-using-an-integrated-cache/) — Uber Engineering.
  - [A Crash Course in Caching - Part 2](https://blog.bytebytego.com/p/a-crash-course-in-caching-part-2) — ByteByteGo.
  - [Redis cluster specification](https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/) — Redis docs.
  - [Caching strategies for Memcached (lazy loading vs write-through)](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Strategies.html) — AWS ElastiCache docs.
  - [singleflight package](https://pkg.go.dev/golang.org/x/sync/singleflight) — Go docs, for the lab.
- **Papers**
  - [Scaling Memcache at Facebook](https://www.usenix.org/conference/nsdi13/technical-sessions/presentation/nishtala) — Nishtala et al., NSDI '13.
  - [TAO: Facebook's Distributed Data Store for the Social Graph](https://www.usenix.org/system/files/conference/atc13/atc13-bronson.pdf) — Bronson et al., USENIX ATC '13.

---

## 3.3 Caching at Different Levels of Architecture

### Must-cover concepts
- **Levels, from client inward:**
  1. **Browser/app cache:** HTTP cache, Service Worker, local storage.
  2. **DNS cache:** OS stub, resolver. Name lookup only; it sits *beside* the data path.
  3. **CDN edge:** PoPs (points of presence), plus tiered or "shield" caches.
  4. **Reverse proxy / API gateway cache:** Nginx, Varnish, Envoy.
  5. **App in-process L1:** Caffeine, a Go LRU, Redis client-side caching with server-assisted invalidation.
  6. **Remote L2:** Redis/Memcached.
  7. **Database-level:** buffer pool, OS page cache, materialized views, and denormalized precomputed columns (Arpit's `total_posts` example).
- **HTTP caching semantics (RFC 9111). A beginner must learn these exactly:**
  - `max-age` and `s-maxage` (the shared-cache override).
  - `public` vs `private`.
  - `no-cache` means *store but revalidate every time*; it does **not** mean "do not cache". `no-store` means do not store.
  - `immutable` (RFC 8246).
  - `stale-while-revalidate` and `stale-if-error` (RFC 5861).
  - `Vary`.
  - Validators: `ETag`/`If-None-Match` and `Last-Modified`/`If-Modified-Since`, answered with **304 Not Modified** and no body.
  - Heuristic freshness when no explicit expiry is given.
- **The versioned-URL pattern.** Fingerprinted filenames (`app.3f9a1c.js`) with `max-age=31536000, immutable`, and short or `no-cache` for the HTML that references them. Invalidation becomes "change the name" instead of "purge everywhere".
- **CDN mechanics:**
  - Pull versus push.
  - The cache key (URL plus selected headers/cookies; a bad key gives low hit ratio *or* data leaks).
  - Tiered caching (edge → upper tier → origin) to collapse misses.
  - Request collapsing at the edge.
  - Purge by URL versus by tag (tag purge is hard: Cloudflare needed CacheDB, a per-machine index).
  - Long-tail content misses at the edge.
- **Trade-off: the closer the cache, the cheaper the hit and the harder the invalidation.** You can purge your own Redis in about 1 ms. You *cannot* purge a user's browser cache, so only TTL or a URL change will refresh it.
- **Security:** never let a shared cache store personalized responses. Use `private` / `no-store`, a cache key that includes auth, and `Vary` correctly. Web cache deception and poisoning are real attack classes.
- **Application-level edge caches** are a step beyond HTTP: Slack's Flannel caches *team data*, not HTTP responses, near users.

### Legacy errors and misleading claims
- **"Pushing immutable or versioned assets to edge PoPs eliminates origin RTT entirely"** only holds on a hit. Facebook's edge caches hit just 58% for photos because of the long tail, and the paper showed collaborative (tiered) edges would cut origin-to-edge bandwidth 42%.
- **"API GW caches idempotent GET responses"** has the wrong criterion. HTTP caches store responses to *safe* methods (GET/HEAD) that are marked cacheable. Idempotent methods like PUT and DELETE are not cacheable, and an authenticated GET must not go into a shared cache without `private`/`Vary` handling.
- **"Speed of light limits cross-continent RTT (~100–150 ms)"** needs refining. Light in fiber travels ~200 km/ms, so NY↔London (~5,600 km) has a floor of ~56 ms RTT. 150 ms is the CA↔Netherlands figure from the latency table. Present it as "distance / 200 km/ms × 2, plus routing overhead".
- **DNS is placed inline** in the request chain (see the stage-level correction).
- **"CDN only caches static images/JS" is rightly dropped,** but the writer should add the caveat: dynamic API caching at the edge needs a correct cache key and short `s-maxage` with `stale-while-revalidate`.

### First-principles angle
- **Root problem:** bytes must cross distance and layers. Each layer a request passes through could have answered it, so where you answer determines latency, cost, and how fast you can take a change back.
- **Ground truths:**
  - Light in fiber is ~200 km/ms.
  - A TLS+TCP connection setup costs 1–3 RTTs.
  - A user 8,000 km from origin pays ≥80 ms per RTT before any work.
  - Browser caches are unpurgeable by you.
  - A CDN has hundreds of PoPs (Cloudflare: 330 cities, per the instant-purge post), so purge is a distributed-systems problem.
- **v0: origin only.** Every global user pays full RTT, and the origin serves every byte. Breaks on bandwidth bills and p95 latency for far users.
- **v1: browser caching via `Cache-Control` and ETag.** Repeat visits cost 0 bytes, or a 304. Breaks: you cannot fix a bad deploy until TTL expires, so you need versioned URLs.
- **v2: CDN pull cache.** First-visit latency drops for nearby users. Breaks: long-tail misses at each PoP multiply origin load, and purges are slow.
- **v3: tiered CDN plus request collapsing plus tag-based purge.** Breaks: personalized or dynamic data still goes to origin.
- **v4: app-side L1 + L2 + DB buffer pool for dynamic data.** Plus an application-level edge cache for state-heavy clients (Flannel). Each layer has an explicit TTL and invalidation owner.
- **Validate:**
  - Per-layer hit ratio headers (e.g. `X-Cache: HIT-L1/HIT-L2/MISS`).
  - Bytes saved.
  - A purge-latency SLO.
  - A test that a request with a different auth cookie never receives someone else's cached body.

### Real-world use cases
- **Facebook photo serving (SOSP '13).** Browser → Edge → Origin cache → Haystack. Of 77.2M requests, 65.5% were served by browsers, 20.0% by Edge, 4.6% by Origin, and 9.9% by backend. Edge hit ratio was 58%. S4LRU at the Origin cuts backend requests ~20.7% versus FIFO (paper). https://sigops.org/s/conferences/sosp/2013/papers/p167-huang.pdf
- **Cloudflare Instant Purge.**
  - The old core-hub purge had a global p50 of 1.57 s.
  - The new coreless, per-machine CacheDB (RocksDB) purge has a p50 of 149 ms by tag/host/prefix, a 90.5% improvement.
  - Why tag purge is hard: tags live in response headers but placement depends on the request (post). https://blog.cloudflare.com/instant-purge/
- **Slack Flannel.** An application-level edge cache with consistent-hash team affinity. Startup payload was 7× smaller for a 1.5K-user team and 44× smaller for a 32K-user team; ~4M simultaneous connections and 600K client queries/s (post). https://slack.engineering/flannel-an-application-level-edge-cache-to-make-slack-scale/
- **Stack Overflow (2016).** An L1 in-process HTTP cache plus an L2 Redis cache. ~5.8B Redis hits/day at <2% CPU; question page average render 22.7 ms; 9 primary web servers (post). https://nickcraver.com/blog/2016/02/17/stack-overflow-the-architecture-2016-edition/
- **Giphy CDN (via Arpit's video).** Serves 10B GIFs/day. https://www.youtube.com/watch?v=-bo7oVejgRM

### Numbers to remember
- Light in fiber ≈ 200 km/ms; CA↔Netherlands RTT ≈ 150 ms; same-datacenter RTT ≈ 0.5 ms (latency table).
- A 304 response carries headers only (hundreds of bytes) instead of the full body (HTTP semantics, RFC 9110 conditional requests).
- One year, `max-age=31536000`, is the conventional "forever" for fingerprinted assets (web.dev HTTP cache guide).
- Facebook photos: 65.5 / 20.0 / 4.6 / 9.9% by layer; edge hit 58% (paper).
- Cloudflare purge p50: 1,570 ms → 149 ms across 330 cities (post).
- Chrome's general-content browser hit ratio was a median ~35–45%, as cited in the Facebook photo paper. Facebook's 65.5% was unusually high.

### Diagram ideas
1. **architecture: "Cache layers and who can invalidate them".**
   - Nodes: Browser cache, with DNS cache beside it (dashed side lookup); CDN edge PoP; CDN upper tier/shield; reverse proxy; app servers with L1; Redis L2 cluster; DB with buffer pool.
   - Annotate each with typical hit latency (0 ms / ~10–30 ms / ~1 ms / ~100 ns / ~0.5 ms / ~1–10 ms) and the invalidation mechanism (TTL only / purge API / purge API / delete / delete+CDC / n/a).
2. **sequence: "Conditional GET and revalidation".** Browser → CDN → Origin. First GET returns 200 with ETag and `max-age=60`. Within 60 s the response is served from the browser with no network. After 60 s, `If-None-Match` gets a 304 from the CDN (or origin). With `stale-while-revalidate`, the stale copy is served instantly while a background refresh runs.

### Verified resources
- **Videos**
  - [How Giphy uses CDN to serve 10 billion GIFs every day](https://www.youtube.com/watch?v=-bo7oVejgRM) — Arpit Bhayani.
  - [What Is A CDN? How Does It Work?](https://www.youtube.com/watch?v=RI9np1LWzqw) — ByteByteGo.
  - [HTTP Caching with E-Tags - (Explained by Example)](https://www.youtube.com/watch?v=TgZnpp5wJWU) — Hussein Nasser.
  - [Cloudflare's 150ms global cache purge | Deep Dive](https://www.youtube.com/watch?v=Ou-4rfillYo) — Hussein Nasser.
  - Also:
    - [Browser Caching Best Practices, When to use no-cache vs max-age](https://www.youtube.com/watch?v=z4XdfFscxSk) — Hussein Nasser.
    - [How DNS really works and how it scales infinitely?](https://www.youtube.com/watch?v=g_gKI2HCElk) — Arpit Bhayani.
    - [What is a CDN (Content Delivery Network)?](https://www.youtube.com/watch?v=b4_6thkYZXs) — Gaurav Sen.
    - [How MySQL's Midpoint Insertion Strategy Prevents Cache Pollution](https://www.youtube.com/watch?v=DMfr9jMLnz0) — Arpit Bhayani (DB-level cache).
- **Blogs and articles**
  - [HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Caching) — MDN.
  - [Prevent unnecessary network requests with the HTTP Cache](https://web.dev/articles/http-cache) — web.dev.
  - [How Does a CDN Handle Content Replication](https://arpitbhayani.me/blogs/cdn-content-replication) — Arpit Bhayani.
  - [Tiered Cache Smart Topology](https://blog.cloudflare.com/tiered-cache-smart-topology/) — Cloudflare; docs: [Tiered Cache](https://developers.cloudflare.com/cache/how-to/tiered-cache/).
  - [Client-side caching reference](https://redis.io/docs/latest/develop/reference/client-side-caching/) — Redis docs (L1 with server-assisted invalidation).
  - [How MySQL Avoids Performance Hits from Table Scans](https://arpitbhayani.me/blogs/midpoint-insertion-caching-strategy) — Arpit Bhayani (buffer pool).
- **Papers and specs**
  - [An Analysis of Facebook Photo Caching](https://sigops.org/s/conferences/sosp/2013/papers/p167-huang.pdf) — Huang et al., SOSP '13.
  - [RFC 9111: HTTP Caching](https://www.rfc-editor.org/rfc/rfc9111) — IETF.
  - [RFC 5861: HTTP Cache-Control Extensions for Stale Content](https://www.rfc-editor.org/rfc/rfc5861) — IETF.

---

## Lab notes for writers (all three topics)
- **3.1:** an O(1) LRU (hash map + doubly linked list), TTL with jitter, singleflight, and negative caching. Add a check: replay a Zipf(α≈1) trace and plot hit ratio against cache size for FIFO versus LRU. Students will see the small gap that the Twitter paper reported.
- **3.2:** reproduce the update-then-delete race with barriers, then fix it with a version-checked fill (compare-and-set on a row version). Optional: a CRC16-mod-16384 slot mapper.
- **3.3:** an origin server with ETag/304, `Cache-Control`, `X-Cache-Layer`, and a purge endpoint. Add a check that `Cache-Control: private` responses are never served from a shared proxy.

## Stage 3 reading list
- [Scaling Memcache at Facebook](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) — NSDI '13 · the canonical look-aside cache paper: leases, delete-on-write, Gutter, cross-region invalidation.
- [Cache made consistent](https://engineering.fb.com/2022/06/08/core-infra/cache-made-consistent/) — Engineering at Meta · the fill/invalidate race explained and measured, from 6 to 10 nines.
- [How Uber Serves Over 40 Million Reads Per Second from Online Storage Using an Integrated Cache](https://www.uber.com/blog/how-uber-serves-over-40-million-reads-per-second-using-an-integrated-cache/) — Uber Engineering · cache-aside plus CDC plus versioned fills, with cost numbers.
- [Caching challenges and strategies](https://aws.amazon.com/builders-library/caching-challenges-and-strategies/) — AWS Builders' Library · the cache as a dependency, soft/hard TTL, negative caching, coalescing.
- [An Analysis of Facebook Photo Caching](https://sigops.org/s/conferences/sosp/2013/papers/p167-huang.pdf) — SOSP '13 · real hit ratios at browser, edge, origin, and backend layers.
- [A large scale analysis of hundreds of in-memory cache clusters at Twitter](https://www.usenix.org/conference/osdi20/presentation/yang) — OSDI '20 · TTLs, write-heavy caches, and FIFO versus LRU in production.
- [Instant Purge: invalidating cached content in under 150ms](https://blog.cloudflare.com/instant-purge/) — Cloudflare Blog · why CDN invalidation is a distributed-systems problem.
- [TinyLFU: A Highly Efficient Cache Admission Policy](https://arxiv.org/abs/1512.00727) — arXiv · the idea behind Caffeine's eviction and modern admission control.
- [HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Caching) — MDN · the clearest reference for browser and CDN cache headers.
