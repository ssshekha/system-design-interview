# Stage 8 Research Brief: Common Utilities (Designing Utilities)

Stage question: how do we build sharp, reusable infrastructure tools for uniqueness (short codes), fairness (rate limits), safety (inline abuse masking) and polite discovery (crawlers)?

Topics: 8.1 URL Shortener · 8.2 API Rate Limiter · 8.3 Realtime Abuse Masker · 8.4 Web Crawler.

One thread ties the stage together. Each utility sits on a **hot path**: every redirect, every API call, every chat message, every fetch. So each one needs an **O(1) or O(length) decision with no coordination on the critical path**. Uniqueness is pre-allocated (ID ranges). Fairness is a counter that is approximately correct (sliding-window counters, local buckets with batched sync). Safety uses an automaton that was compiled ahead of time and is swapped atomically. Politeness uses a heap of per-host "next allowed time" values. Writers should name this pattern explicitly: **do the expensive work off the hot path, and keep the hot path a lookup.**

---

## 8.1 Designing a URL Shortener

### Must-cover concepts
- **Two very different paths.** A *write* (shorten) is rare and can take about 50 ms. A *read* (redirect) is about 100× more frequent and must be cache-served at the edge. These are separate scaling problems: the ID scheme is the write-path problem, and the cache/CDN is the read-path problem.
- **Short-code generation options** and their failure modes:
  1. Auto-increment ID + Base62. Simple, collision-free, and sequential. Sequential codes leak volume and make codes enumerable.
  2. Hash (MD5/SHA-256) of the URL, truncated to 7 Base62 chars. Collisions follow the birthday bound (worked example below), so it needs a unique constraint plus retry-with-salt. One benefit: identical long URLs dedupe naturally.
  3. Random 7-char code + unique-constraint insert + retry. Simple and unguessable. Retries rise as the space fills.
  4. Range allocation / Key Generation Service (KGS). A coordinator (DB row, ZooKeeper/etcd) hands each app server a block (for example 1,000,000 IDs). The server issues from memory. If the server crashes, at most one block is lost, which is fine.
  5. Snowflake-style 64-bit IDs (time + machine + sequence). Coordination-free, but they encode to about 11 Base62 chars, longer than 7.
  6. Obfuscation: encode a sequential ID with a bijective shuffle (Feistel or multiply-by-coprime-mod-N) or with Sqids (formerly Hashids). You get short and unique *and* non-enumerable codes. Note: this is obfuscation, not security.
- **Base62** = `[0-9a-zA-Z]`. It is URL-safe without escaping. Base64 adds `+/` (or `-_` in its URL-safe variant, RFC 4648). Seven characters give 62^7 = 3,521,614,606,208 codes.
- **Redirect semantics** (RFC 9110):
  - 301 Moved Permanently / 308 Permanent Redirect: cacheable by default (heuristically).
  - 302 Found / 307 Temporary Redirect: not cached unless headers say so.
  - 307/308 preserve the HTTP method. 301/302 historically let clients switch POST→GET.
  - **Cache-Control decides how long a browser skips you, not the status code alone.**
- **Analytics** should be async: emit a click event to a queue/log and aggregate in a stream job. Never do a synchronous DB `UPDATE clicks = clicks + 1` per redirect; it becomes a hot row.
- **Custom aliases, expiry and abuse.** Reserve namespaces. Return 404/410 for expired codes. Run phishing and malware checks: shorteners are a favorite phishing vector, and link-scanning bots and previewers (Slack, iMessage) inflate click counts.
- **Durability promise / link rot.** A shortener is a forever-promise to everyone who printed the link. Google's goo.gl shutdown is the cautionary tale.
- **Storage sizing.** About 500 bytes per row (code, long URL, owner, created/expiry). That gives about 500 GB per billion links, which is one big Postgres node or a KV store (DynamoDB/Cassandra) keyed by code.

### Legacy errors and corrections
- "301 is permanently browser-cached … 302 hits origin" is oversimplified. Browsers cache 301 heuristically unless `Cache-Control` says otherwise, and you *can* bound it. Observed with `curl -I` on a Bitly short link (bit.ly/github) (Dec 2026): Bitly returns **`301` with `cache-control: private, max-age=90`**. That gets permanent-redirect SEO semantics while still seeing repeat clicks after 90 s. TinyURL returned `308` with `no-cache`. Teach it as "status code = semantics; Cache-Control = how often you see the click."
- "Add Snowflake/range allocators … only when global *redirect* QPS hits 100k+" conflates the paths. ID generation scales with *write* QPS. Redirect QPS is solved by caching (Redis/CDN), not by ID schemes.
- "Truncated hashes cause collisions that require slow retry queries" is overstated. With a unique index, a retry is one extra indexed insert, and it's rare until millions of rows. The real problem is the birthday curve (see numbers).
- Legacy videos (KodeKloud, "chalk by garv") are generic interview compilations. Replace them with the ones below.

### First-principles angle
- **Root problem:** map a long string to a short, unique, durable token, and resolve it in under 10 ms for billions of reads.
- **Ground truths:**
  - 62^7 ≈ 3.5 × 10^12 codes. At 100 M new links/month that is about 2,900 years of space.
  - Birthday bound: with random 7-char codes, there is a 50% chance of at least one collision after √(2·ln2·62^7) ≈ **2.2 million** links.
  - Read:write ≈ 100:1 or more.
  - A Redis GET is about 0.1–0.5 ms in-DC. A cross-continent RTT is about 100–150 ms, so redirects belong at the edge.
- **v0 → vN:**
  - **v0:** single Postgres, `BIGSERIAL` id → Base62, 302. *Breaks:* codes are enumerable (scrapers walk `/a`, `/b`, …). A single primary caps writes at a few thousand per second. Every redirect hits the DB.
  - **v1:** add a Redis cache-aside on code→URL plus async click events. *Breaks:* the write path is still a single sequence. Multi-region writes need a global counter.
  - **v2:** range-allocated IDs per app server (a KGS that leases blocks) plus bijective obfuscation. *Breaks:* blocks are lost on crash (acceptable). Global reads are still slow far from the origin.
  - **v3:** CDN/edge redirect with short `max-age`, a phishing/malware scanner on write, TTL/expiry and a 410 path, and a KV store keyed by code (partitioned by hash of code). *Validate:* p99 redirect latency, cache hit rate above 95%, zero duplicate codes under concurrent load tests, and a click-count reconciliation between the event log and aggregates.

### Real-world use cases
- **Flickr ticket servers (2010).** Two MySQL servers hand out IDs with `REPLACE INTO` + `LAST_INSERT_ID()`. One uses `auto-increment-increment=2` with offset 1 (odd IDs), the other offset 2 (even IDs), and clients round-robin between them. This is the cheapest centralized range allocator. Odd and even drift apart, which "hurts no one." https://code.flickr.net/2010/02/08/ticket-servers-distributed-unique-primary-keys-on-the-cheap/
- **Twitter Snowflake (2010).** 64-bit IDs: 41-bit ms timestamp, 10-bit worker ID, 12-bit sequence, giving about 4,096 IDs/ms per worker. Roughly time-sortable with no coordination. https://github.com/twitter-archive/snowflake/tree/snowflake-2010 · announcement: https://blog.x.com/engineering/en_us/a/2010/announcing-snowflake
- **Instagram sharded IDs (2012).** IDs are generated inside Postgres via PL/pgSQL: 41 bits of ms since a custom epoch, 13 bits of logical shard ID, and 10 bits of per-shard sequence (1,024 per ms per shard). https://medium.com/instagram-engineering/sharding-ids-at-instagram-1cf5a71e5a5c
- **goo.gl shutdown: the durability lesson.** Google stopped new goo.gl links in 2018. In 2024 it announced deactivation, and later narrowed it to links with no recent activity, which stopped working after **25 Aug 2025**. Google said that over 99% of goo.gl URLs had no activity in the last month. Links generated by Google apps (for example Maps) keep working. https://developers.googleblog.com/en/google-url-shortener-links-will-no-longer-be-available/ and https://developers.googleblog.com/en/transitioning-google-url-shortener-to-firebase-dynamic-links/
- (Optional) **Discord snowflakes**: Twitter's layout with a 2015 epoch, returned as strings because JavaScript numbers lose precision above 2^53. https://docs.discord.com/developers/reference

### Numbers to remember
| Number | Value | Source |
|---|---|---|
| 62^7 | 3.52 × 10^12 codes | arithmetic |
| 50% collision point, random 7-char Base62 | ≈ 2.2 M codes | birthday bound √(2 ln2 · N) |
| Snowflake capacity | 4,096 IDs/ms/worker; 41-bit ms ≈ 69 years | Twitter Snowflake repo |
| Instagram per-shard sequence | 1,024 IDs/ms/shard | Instagram Engineering |
| Bitly redirect cache | 301 + `max-age=90` | observed via curl, Dec 2026 |
| Row size × 1 B links | ≈ 0.5 TB | estimate (≈ 500 B/row) |

### Diagram ideas
1. **sequence**: "Shorten then redirect." Client → API → KGS (lease block, only when exhausted) → DB insert → return code. Then Browser → CDN edge (miss) → Redirect service → Redis (miss) → KV store → 301 + `Cache-Control: max-age=90` → Browser → Target. A side arrow from the redirect service to the click-event queue → stream aggregator.
2. **architecture**: write path vs read path split. Nodes: Client, LB, Shorten API, ID Range Allocator (etcd/DB), URL KV store (partitioned by code), Redis cache, CDN edge, Redirect service, Kafka click log, Analytics store, Malware/phishing scanner.

### Verified resources
- Videos:
  - [How Does a URL Shortener Work?](https://www.youtube.com/watch?v=HHUi8F_qAXM). ByteByteGo. A concise visual of the hash vs ID approach and 301/302.
  - [Beginner System Design Interview: Design Bitly w/ a Ex-Meta Staff Engineer](https://www.youtube.com/watch?v=iUU4O1sWtJA). Hello Interview. Full walkthrough with counter + cache + scaling.
  - [What happens when ID column reaches its max value - Dissecting GitHub Outage](https://www.youtube.com/watch?v=ZFRAFTn0cQ0). Arpit Bhayani. Why ID width matters (INT overflow).
  - [Design a URL Shortener (Bitly) - System Design Interview](https://www.youtube.com/watch?v=qSJAvd5Mgio). NeetCodeIO.
- Blogs and docs:
  - [Ticket Servers: Distributed Unique Primary Keys on the Cheap](https://code.flickr.net/2010/02/08/ticket-servers-distributed-unique-primary-keys-on-the-cheap/). Flickr.
  - [Sharding & IDs at Instagram](https://medium.com/instagram-engineering/sharding-ids-at-instagram-1cf5a71e5a5c). Instagram Engineering.
  - [RFC 9110 §15.4 Redirection 3xx](https://www.rfc-editor.org/rfc/rfc9110#name-redirection-3xx) and [MDN 301](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/301) / [MDN 302](https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/302).
  - [Sqids (formerly Hashids)](https://sqids.org/). Obfuscating sequential IDs into short codes.
- Papers/specs: [RFC 9562 (UUIDs, including time-ordered UUIDv7)](https://www.rfc-editor.org/rfc/rfc9562) · [RFC 4648 (Base64/Base32 encodings)](https://www.rfc-editor.org/rfc/rfc4648).

---

## 8.2 Designing an API Rate Limiter

### Must-cover concepts
- **Why limit:** protect shared capacity, enforce fairness between tenants (noisy neighbors), contain runaway clients and scripts, and enforce monetized quotas. *Rate limiting* (per-client policy) is different from *load shedding* (server protecting itself regardless of who is calling). Stripe runs both.
- **Identity key:** API key > user ID > IP. IP is weak because of NAT/CGNAT (many users share one IP) and botnets (one attacker, many IPs).
- **The five algorithms** (the legacy table is mostly good; see the corrections). Token bucket (rate r, capacity b) is the industry default (Stripe, AWS API Gateway, Databricks). Teach **GCRA** as the "token bucket in one timestamp" variant used by redis-cell/Stripe-style limiters.
- **Atomicity:** read-modify-write must be one atomic step. Options: `INCR` + `EXPIRE` for fixed windows, a Lua script/`EVAL` for token bucket, or in-memory state on a single owner shard. Figma avoided Lua by choosing an algorithm that only needs `INCR`/`HINCRBY`.
- **Where to enforce:** client SDK, edge/CDN, API gateway/sidecar (Envoy), or in-app middleware. Global vs per-PoP counting: Cloudflare counts per PoP because anycast pins a client to a PoP.
- **Distributed accuracy vs latency.** A synchronous central-store call on every request adds one RTT and creates a single point of failure. The alternative is local counting with periodic batched sync, accepting a bounded overshoot (Databricks targets about 5%).
- **Failure policy:** fail-open (availability, Stripe's default) vs fail-closed (security-critical endpoints such as login/OTP).
- **Client contract:**
  - `429 Too Many Requests` with `Retry-After` (RFC 6585).
  - `RateLimit-Policy` / `RateLimit` headers (IETF httpapi draft). The legacy `X-RateLimit-*` headers are de facto.
  - Clients should back off with jitter.
- **Cost-weighted limits:** Shopify GraphQL charges by query complexity, not request count.

### Legacy errors and corrections
- Table row "Leaky Bucket … Memory O(b)" is only true for the *queue* form. The *meter* form (leaky bucket as meter ≈ GCRA) is O(1). Name both.
- "Sliding Counter ~99.9% accuracy" is vague. Cloudflare measured **0.003% of requests wrongly allowed or limited** over 400 M requests from 270 k sources. The average rate error was 6%, and there were no false positives.
- "Use Redis `TIME`" is fine inside Lua, but the bigger clock lesson is GitHub's: mixing an app-server clock with Redis TTL made the reset header wobble by one second.
- "Sync periodically or shard locally" is correct but needs its cost spelled out: overshoot between syncs (Databricks: about 100 ms reports, ≤ 5% overshoot target).
- Legacy video links are generic compilations. Legacy reading links (systemdesignschool, techscreen, systemdesign.one) are secondary sources. Replace them with primary engineering blogs.

### First-principles angle
- **Root problem:** a shared, finite resource needs a per-tenant budget enforced at request time, across many servers, without making each request slower or less available.
- **Ground truths:**
  - In-process counter ≈ 100 ns.
  - Redis round-trip in-DC ≈ 0.2–1 ms. Databricks saw P99 10–20 ms for a service hop.
  - A fixed window lets up to 2× the limit through across a boundary.
  - A sliding log stores one entry per request. Figma's example: 500 req/day × 10 k users = 5 M values ≈ 20 MB.
  - A sliding-window counter stores 2 integers (Cloudflare), or about 60 sub-window counters (Figma: about 2.4 MB for the same example).
- **v0 → vN:**
  - **v0:** in-memory fixed-window counter in one process. *Breaks:* a second app instance doubles the effective limit, and boundary bursts let 2× through.
  - **v1:** central Redis with `INCR` + `EXPIRE`. *Breaks:* boundary bursts remain, Redis is a SPOF, and every request pays an RTT.
  - **v2:** token bucket or sliding-window counter in a Lua script, with keys sharded across Redis primaries and replicas (GitHub). *Breaks:* tail latency at millions of RPS, hot keys, and replica staleness (GitHub's "rejected yet `Remaining: 5000`" bug).
  - **v3:** local enforcement with async batch reporting to an owner shard that returns reject instructions (Databricks), or per-PoP counting plus a broadcast mitigation flag (Cloudflare). Add dark-launch mode, fail-open, and alerts on trigger rates (Stripe). *Validate:* replay production traffic in shadow mode, measure overshoot against the policy, and check the p99 latency added by the limiter. Chaos-test a Redis outage.

### Real-world use cases
- **Stripe: four limiters.**
  - Request-rate limiter (token bucket in Redis).
  - Concurrent-requests limiter (example cap: 20 in flight).
  - Fleet-usage load shedder (reserves about 20% of capacity for critical requests such as charges; the rest get 503).
  - Worker-utilization load shedder (sheds test-mode traffic first).
  - Advice: dark launch, fail open, return 429/503 with clear messages. https://stripe.com/blog/rate-limiters
- **Cloudflare: sliding-window counter at millions of domains.** Estimated rate = prev × (overlap fraction) + current. Counters live in Twemcache behind Twemproxy with consistent hashing, using only GET/SET/INCR (no CAS under attack). Increments are async, and a per-PoP mitigation flag is cached locally until expiry. https://blog.cloudflare.com/counting-things-a-lot-of-different-things/
- **GitHub: sharded, replicated Redis limiter.** They moved from shared Memcached, where eviction under memory pressure wiped live counters, to Redis with client-side sharding, primary+replicas, TTLs and Lua. Two bugs are worth teaching: reset-time wobble from mixing clocks, and stale replica reads. https://github.blog/engineering/infrastructure/how-we-scaled-github-api-sharded-replicated-rate-limiter-redis/
- **Figma: sliding-window counters without Lua.** An hourly limit becomes 60 one-minute buckets in a Redis hash, and the limiter sums the last hour. It is accurate to about 1 s, errs strict, and uses about 10× less memory than a sliding log. https://www.figma.com/blog/an-alternative-approach-to-rate-limiting/
- Also usable:
  - **Databricks** moved from Envoy → Redis to in-memory sharded counters with optimistic 100 ms batch reporting, giving about 10× lower tail latency (ByteByteGo write-up). https://blog.bytebytego.com/p/high-performance-rate-limiting-at
  - **Shopify** GraphQL uses a 1,000-point bucket restored at 50 points/s. Object = 1 point, connection = 2 + n, mutation = 10. https://shopify.engineering/rate-limiting-graphql-apis-calculating-query-complexity

### Numbers to remember
| Number | Value | Source |
|---|---|---|
| Cloudflare sliding-counter error | 0.003% of requests misjudged (400 M requests) | Cloudflare blog |
| Fixed-window worst case | 2× limit across a boundary | algorithm property |
| Figma memory: sliding log vs counters | ≈ 20 MB vs ≈ 2.4 MB (10 k users, 500/day) | Figma blog |
| Stripe critical-capacity reservation | ≈ 20% reserved | Stripe blog |
| Shopify GraphQL bucket | 1,000 points, +50/s | Shopify Engineering |
| AWS API Gateway | token bucket; default account limit 10,000 RPS, burst 5,000 per Region (adjustable) | AWS docs/quotas |
| Databricks overshoot target | ≤ ≈ 5% with 100 ms batch reports | ByteByteGo / Databricks |

### Diagram ideas
1. **lifecycle**: token-bucket state. States are Full (b tokens), Partially drained, Empty (reject 429). Transitions: request consumes 1 (or cost c), refill r/s over time, and a burst drains to Empty. Annotate `Retry-After = (c - tokens)/r`.
2. **architecture**: distributed limiter evolution. Clients → Edge/PoP local limiter → API gateway (Envoy) sidecar → Limit service shards (owner per key, consistent hashing) ↔ Redis/in-memory counters. A background "batch report every 100 ms" arrow returns reject instructions. Show fail-open on timeout.
   - Alternative **timeline**: a fixed window vs sliding-window counter over 0:00–2:00 with a burst at 0:59/1:00.

### Verified resources
- Videos:
  - [Inside Stripe's Rate Limiter Architecture](https://www.youtube.com/watch?v=Oxy-6MAiYPw). Arpit Bhayani. Walks through Stripe's four limiters.
  - [How to Protect Your Systems with Throttling & Rate Limiting - 5 Real-World Use Cases](https://www.youtube.com/watch?v=CW4gVlU0xtU). Arpit Bhayani.
  - [Rate Limiter System Design: Token Bucket, Leaky Bucket, Scaling](https://www.youtube.com/watch?v=YXkOdWBwqaA). ByteByteGo.
  - [A bug in the GitHub's Rate Limiter](https://www.youtube.com/watch?v=LAdUhenKDJ8). Arpit Bhayani. Pairs with the GitHub blog.
  - Bonus talk: ["Stop Rate Limiting! Capacity Management Done Right" by Jon Moore](https://www.youtube.com/watch?v=m64SWl9bfvk). Strange Loop. Argues for concurrency limits over rate limits.
- Blogs and docs:
  - [Sliding Window Rate Limiting - Design and Implementation](https://arpitbhayani.me/blogs/sliding-window-ratelimiter). Arpit Bhayani.
  - [Rate Limiting Fundamentals](https://blog.bytebytego.com/p/rate-limiting-fundamentals). ByteByteGo.
  - [Rate Limiting, Cells, and GCRA](https://brandur.org/rate-limiting). brandur.org (ex-Stripe). The best explanation of GCRA.
  - [Fairness in multi-tenant systems](https://aws.amazon.com/builders-library/fairness-in-multi-tenant-systems/). Amazon Builders' Library.
  - [API Gateway request throttling](https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-request-throttling.html) and [API Gateway quotas](https://docs.aws.amazon.com/apigateway/latest/developerguide/limits.html).
- Specs and code:
  - [RFC 6585 (429 Too Many Requests)](https://www.rfc-editor.org/rfc/rfc6585)
  - [IETF RateLimit header fields draft](https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/)
  - [Redis INCR (includes the rate-limiter pattern)](https://redis.io/docs/latest/commands/incr/)
  - [envoyproxy/ratelimit](https://github.com/envoyproxy/ratelimit) (Lyft's open-source global limiter)

---

## 8.3 Designing a Realtime Abuse Masker

(Arpit's syllabus item: mask or flag abusive words in chat/comments in real time, for example `f***`.)

### Must-cover concepts
- **The problem has two halves.**
  1. **Lexical masking:** fast, deterministic, explainable. Find dictionary terms in text and replace them with `*`.
  2. **Semantic moderation:** contextual toxicity, harassment and spam. This is ML: slower, probabilistic, and usually async or "hold for review."
  - Design the hot path around (1) and escalate to (2).
- **Normalization pipeline (order matters):**
  1. Unicode normalize (NFKC folds fullwidth `ｆｕｃｋ`, ligatures, math alphanumerics `𝐟`).
  2. Strip Default_Ignorable code points (zero-width space/joiner). NFKC does **not** remove these.
  3. Map confusables/homoglyphs with the UTS #39 skeleton (Cyrillic `а` → Latin `a`). NFKC does **not** do this.
  4. Case-fold.
  5. Leetspeak map (`@→a`, `1→i`, `0→o`, `$→s`).
  6. Collapse character runs (`fuuuuck` → `fuck`).
  7. Optionally remove separators to catch `f.u.c.k`.
  - Keep an **offset map** from normalized positions back to original positions so the masker stars the *original* characters.
- **Multi-pattern matching:**
  - Naive: K regexes × message length.
  - A trie still restarts at every position.
  - **Aho-Corasick** adds failure links so one left-to-right pass finds all matches: O(n + z) search after O(total pattern length) build.
  - **Hyperscan**: SIMD regex sets.
  - Hash set of tokens: works when you only need whole-word matching.
- **Word boundaries and allowlists (the Scunthorpe problem).** Substring matching flags "Scunthorpe," "classic," "assassin." Require boundaries for short terms, keep an allowlist of benign superstrings, and support wildcard rules per term (Discord: `*cat`, `cat*`, `*cat*`).
- **Policy per community:** severity tiers, actions (mask, block, hold for review, timeout user), and per-locale dictionaries.
- **Hot reload:** build the new automaton off-thread, then swap a pointer atomically (RCU-style). Distribute dictionaries via config push or pub/sub with versioning. Never rebuild on the request path.
- **Latency budget:** chat fan-out targets roughly 100–200 ms end to end, so masking should be about 1 ms or less. ML in the loop must be small and optimized (Roblox: under 20 ms median on CPU) or run async.
- **Feedback loop:** user reports + moderator decisions → dictionary/ML updates. Measure precision and recall, not just "blocked count."

### Legacy errors and corrections
- "Unicode NFKC + homoglyph folding collapses adversarial obfuscation." NFKC does **not** map Cyrillic/Greek homoglyphs to Latin and does **not** strip zero-width characters. You need UTS #39 confusables (skeleton) plus Default_Ignorable removal. NFKC covers compatibility forms only.
- "Aho-Corasick … O(L + Z), independent of dictionary size" is true for match *time* only. Build time and memory grow with the total pattern length (× alphabet if using dense transition tables), and large automata lose CPU-cache locality. The legacy also mixes notations (O(L + Z) and O(M + N)); use one: n = text length, m = total pattern length, z = matches.
- "Catches 95% of explicit slurs in < 2 ms" is an **unsourced number**. Drop it or label it as illustrative.
- The legacy "Read" link (system-design-primer) has no content on this topic. Replace it.

### First-principles angle
- **Root problem:** detect a large, changing set of forbidden patterns inside adversarially obfuscated text, inline, with predictable sub-millisecond cost, and without masking innocent words.
- **Ground truths:**
  - A chat message is usually under 500 chars.
  - A naive scan is O(n·K). With K = 10,000 terms and n = 200 chars, that is about 2 M comparisons per message. Aho-Corasick does about 200 state transitions.
  - Unicode has over 150 k characters and thousands of confusable mappings.
  - ML text classifiers cost about 10–300 ms per call. Roblox: vanilla BERT ≈ 330 ms → optimized DistilBERT under 20 ms median.
- **v0 → vN:**
  - **v0:** `for word in blocklist: text.replace(word, '***')`. *Breaks:* O(n·K) CPU, the Scunthorpe problem, and trivial bypass (`f u c k`, `fцck`).
  - **v1:** tokenize + hash-set lookup for exact words. *Breaks:* obfuscation and multi-word phrases.
  - **v2:** normalization pipeline + Aho-Corasick over normalized text + boundary rules + allowlist + offset mapping back to the original. *Breaks:* context ("I'll kill this bug" vs a threat), new slang, and dictionary updates that need restarts.
  - **v3:** versioned dictionaries with atomic automaton swap, per-tenant rule sets, and async ML scoring (Perspective-style) that can retroactively hide, hold or escalate. A small optimized model goes inline only for high-risk surfaces. *Validate:* a labeled corpus of benign and abusive text plus adversarial variants; track false-positive rate (Scunthorpe set) and recall; benchmark p99 latency with a 10 k / 100 k-term dictionary.

### Real-world use cases
- **Discord AutoMod.**
  - Server-configurable keyword filters: up to 3 custom filters with **1,000 keywords each**, plus wildcards.
  - A built-in "Commonly Flagged Words" list (insults/slurs, sexual content, severe profanity).
  - Spam and mention-spam filters (up to 50 unique mentions).
  - Actions: block the message, alert a log channel, or time out the user.
  - This is a lexical fast path exposed as product. https://discord.com/safety/auto-moderation-in-discord
- **Roblox text classification at 1 B+/day.** A BERT-based text classifier runs on CPUs: over 25,000 inferences/s. The median dropped from about 330 ms to under 20 ms via DistilBERT, dynamic shapes, int8 quantization and caching (40% hit rate). This shows what it takes to put ML near the hot path. https://about.roblox.com/newsroom/2020/05/scaled-bert-serve-1-billion-daily-requests-cpus/
- **Google Jigsaw Perspective API.** Multilingual character-level transformers score toxicity. Character-level modeling is chosen partly for robustness to obfuscation. This is the async/semantic layer. https://arxiv.org/abs/2202.11176
- **Hyperscan (Intel), used in IDS/WAF and DPI.** It matches thousands of regexes simultaneously with SIMD; the same problem shape at network speed. https://www.usenix.org/conference/nsdi19/presentation/wang-xiang

### Numbers to remember
| Number | Value | Source |
|---|---|---|
| Aho-Corasick search | O(n + z) after O(m) build | Aho & Corasick 1975; cp-algorithms |
| Discord keyword filter capacity | 3 custom filters × 1,000 keywords | Discord Safety Center |
| Roblox BERT serving | 1 B+/day, 25 k+/s, < 20 ms median (from ≈ 330 ms) | Roblox blog |
| Roblox CPU vs GPU | 3,000+ inf/s on 36-core Xeon vs 500 on V100 (≈ 6× per $) | Roblox blog |
| Naive vs automaton | 10 k terms × 200 chars ≈ 2 M ops vs ≈ 200 transitions | arithmetic |

### Diagram ideas
1. **dataflow**: inline masking pipeline. Raw message → Unicode NFKC → strip zero-width/default-ignorables → UTS #39 skeleton (confusables) → casefold + leet map + run-collapse (keeping an offset map) → Aho-Corasick automaton (dictionary vN) → boundary + allowlist check → mask original spans → deliver. A side branch goes from the message to the async ML scorer → moderation queue → retroactive hide. A dictionary store → builder → atomic pointer swap feeds the automaton.
2. **tree**: Aho-Corasick trie for {he, she, his, hers}, with goto edges solid and failure links dashed, and output sets on nodes. This is the classic textbook example and teaches failure links visually.

### Verified resources
- Videos:
  - [Advanced Data Structures: Aho-Corasick Automaton](https://www.youtube.com/watch?v=O7_w001f58c). Niema Moshiri (UCSD). Rigorous and clear.
  - [Ctrl+F on steroids - Aho-Corasick Algorithm (pt. 1)](https://www.youtube.com/watch?v=XWujo7KQL54). ComputerBread. Visual intuition.
  - [The Mötley Crüe Guide to Unicode Normalization](https://www.youtube.com/watch?v=yoyhwPCq5Fg). Dylan Beattie. Normalization forms, explained entertainingly.
  - [Harmful Content Detection / Content Moderation | ML System Design Problem Breakdown](https://www.youtube.com/watch?v=9KUC_nHydZg). Hello Interview. The ML/async layer.
- Blogs and docs:
  - [Aho-Corasick algorithm](https://cp-algorithms.com/string/aho_corasick.html). cp-algorithms. Construction and complexity.
  - [UTS #39: Unicode Security Mechanisms](https://www.unicode.org/reports/tr39/). Confusables and skeleton.
  - [UAX #15: Unicode Normalization Forms](https://unicode.org/reports/tr15/).
  - [Scunthorpe problem](https://en.wikipedia.org/wiki/Scunthorpe_problem). Wikipedia. Catalog of real false positives.
  - [BurntSushi/aho-corasick](https://github.com/BurntSushi/aho-corasick). Production Rust implementation (used by ripgrep), with good design notes on NFA vs DFA memory trade-offs.
- Papers:
  - [Efficient string matching: an aid to bibliographic search (Aho & Corasick, CACM 1975)](https://dl.acm.org/doi/10.1145/360825.360855)
  - [Hyperscan: A Fast Multi-pattern Regex Matcher for Modern CPUs (NSDI 2019)](https://www.usenix.org/conference/nsdi19/presentation/wang-xiang)
  - [A New Generation of Perspective API (arXiv 2202.11176)](https://arxiv.org/abs/2202.11176)

---

## 8.4 Designing a Web Crawler

### Must-cover concepts
- **The loop:** frontier → pick URL → DNS resolve (cached) → robots.txt check (cached) → fetch → parse/extract links → normalize URLs → URL-seen test → content-seen test → store → enqueue.
- **URL frontier = priority × politeness (Mercator design).**
  - *Front queues*, one per priority level, decide *what matters*.
  - *Back queues*, each holding a single host, decide *what is safe to hit now*.
  - A **min-heap keyed by "next allowed fetch time" per host** blocks a worker until its host is eligible.
  - Mercator used about **3× as many back queues as crawler threads** and waited about 10× the last download time before re-contacting a host.
- **Politeness:** robots.txt (RFC 9309) defines User-agent groups, Allow/Disallow, and most-specific (longest) match wins. Parse at least 500 KiB and cache for no more than 24 h. `Crawl-delay` is **non-standard**: Google ignores it, though some other crawlers honor it. Also adapt to server latency and 429/503 responses.
- **DNS is a hidden bottleneck.** Mercator found DNS lookups took 70% of each thread's elapsed time because of synchronized resolvers. A custom async resolver cut that to 14%. Cache DNS per host.
- **URL normalization:** lowercase scheme and host, drop default ports and fragments, sort or strip tracking params, resolve relative links, apply canonical tags.
- **Dedup at two levels:**
  - URL-seen: a hash set on disk, or a Bloom filter. A false positive means a *new* URL is never crawled, which is the accepted trade-off.
  - Content-seen: an exact checksum, or a near-duplicate fingerprint (SimHash: 64-bit, near-dups within Hamming distance ≤ 3; MinHash for Jaccard similarity).
- **Traps:** infinite calendars, session IDs in URLs, and link farms/spam. Defenses: max depth/URL length, per-host page budgets, and pattern detection. IRLbot's STAR/BEAST budget hosts by domain reputation (in-degree).
- **Freshness / recrawl scheduling:** pages change at different rates. Prioritize by change rate and importance, using HTTP conditional GET (`If-Modified-Since`/ETag) and sitemaps.
- **Distribution:** partition the frontier by **hostname hash** so one node owns each host's politeness. About 80% of links are relative (same host) and stay local, per Mercator.
- **Modern twists:** JavaScript rendering (headless Chromium) costs 10–100× a plain fetch, so render only when needed. AI-crawler etiquette: sites now block AI bots via robots.txt and the CDN.

### Legacy errors and corrections
- "Host-sharded back queues trace to politeness (1 req/sec/host)." There is no universal 1 req/s rule. Mercator used delay ≈ 10× the last fetch time. Google adapts crawl rate to server health and does not honor `Crawl-delay`. Teach "adaptive per-host delay," with 1 req/s as a toy default.
- "Ignoring robots.txt crawl-delay … gets your IP banned." Crawl-delay is not in RFC 9309 and Google ignores it. Rephrase to "ignoring robots.txt rules and server back-pressure (429/503)."
- "Near-duplicate pages waste 30%+ of crawl bandwidth" is **unsourced in the legacy**. Duplicate and near-duplicate prevalence of around 30% is commonly cited from late-1990s/2000s crawl studies (Broder et al.; Fetterly, Manasse & Najork). Writers should cite it as "studies found roughly a quarter to a third of pages are (near-)duplicates" or drop the number.
- The legacy diagram has the downloader feeding the Bloom filter directly. The URL-seen test applies to *extracted links* after parsing and normalization, not to fetched pages.
- Legacy videos (NILMANI PRASHANT, "Tech With Diagrams") and the Medium link are low-authority. Replace them.

### First-principles angle
- **Root problem:** discover and fetch billions of pages over a slow, unreliable network, as fast as our bandwidth allows, while never overloading any single host and never wasting fetches on duplicates or traps.
- **Ground truths:**
  - Fetch latency is about 100 ms–several s, so throughput comes from concurrency (thousands of in-flight connections), not CPU.
  - Mercator: 4 machines, a 160 Mbit/s link, about 50 M docs/day; network-bound with CPU under 50%.
  - IRLbot: **one server, 41 days, 6.3 B valid HTML pages, 1,789 pages/s, 319 Mb/s, 117 M hosts, 394 B links parsed.**
  - The URL-seen set at 10 B URLs × 8-byte fingerprints is about 80 GB, which is why it goes to disk with batching (IRLbot's DRUM) or a Bloom filter (about 10 bits/URL at 1% false positives ≈ 12.5 GB).
- **v0 → vN:**
  - **v0:** single-threaded BFS with a FIFO queue and an in-memory `set()`. *Breaks:* slow (one fetch at a time), and relative links cluster by host, so a FIFO hammers one server.
  - **v1:** a thread pool on a shared FIFO. *Breaks:* impoliteness (many threads on the same host), the DNS bottleneck, and memory as the seen-set grows.
  - **v2:** Mercator frontier (priority front queues, per-host back queues, next-fetch heap) plus an async DNS cache, robots.txt cache, disk-backed URL-seen, and checksum content-seen. *Breaks:* traps and spam farms consume the budget, and one machine's bandwidth caps throughput.
  - **v3:** partition by host hash across N crawler nodes, with per-domain budgets (IRLbot STAR/BEAST), SimHash near-dup detection, a recrawl scheduler, and selective JS rendering. *Validate:* per-host request-rate histograms (max inter-request gap), the share of 429/503 responses, the duplicate ratio, frontier growth rate, and coverage of a known seed graph.

### Real-world use cases
- **Mercator (Compaq SRC, used by AltaVista research).** The canonical frontier design (front/back queues + heap). Its DNS 70%→14% lesson and checkpointing come from this paper. https://www.cs.cornell.edu/courses/cs685/2002fa/mercator.pdf
- **IRLbot (Texas A&M, WWW 2008).** Showed that quadratic URL-uniqueness checks, BFS order and fixed per-host rate limiting all collapse at billions of pages. Introduced DRUM (disk-batched dedup) and STAR/BEAST (spam-resistant budgets). https://irl.cs.tamu.edu/people/hsin-tsang/papers/www2008.pdf
- **Google.**
  - The 1998 Brin & Page architecture (URL server, distributed crawlers, DNS caches).
  - Production near-dup detection with 64-bit SimHash and Hamming distance k = 3 over about 8 B pages (Manku, Jain, Das Sarma 2007).
  - Today's robots.txt rules: 500 KiB, 24 h cache, 5xx means pause, crawl-delay unsupported.
  - Crawl-budget docs explain adaptive per-host rate.
  - Links: https://snap.stanford.edu/class/cs224w-readings/Brin98Anatomy.pdf · https://research.google/pubs/detecting-near-duplicates-for-web-crawling/ · https://developers.google.com/search/docs/crawling-indexing/robots/robots_txt · https://developers.google.com/search/docs/crawling-indexing/large-site-managing-crawl-budget
- **Common Crawl.** An open, petabyte-scale monthly crawl (the WARC archives behind many LLM training sets). Useful as "what a crawler produces." https://commoncrawl.org/overview
- **Cloudflare AI-bot blocking (2024).** One-click blocking of AI scrapers that ignore robots.txt. Politeness is now enforced by the CDN, not just by etiquette. https://blog.cloudflare.com/declaring-your-aindependence-block-ai-bots-scrapers-and-crawlers-with-a-single-click/

### Numbers to remember
| Number | Value | Source |
|---|---|---|
| IRLbot single server | 6.3 B pages / 41 days; 1,789 pages/s; 319 Mb/s | IRLbot paper abstract |
| Mercator | ≈ 50 M docs/day on 4 machines, 160 Mbit/s link, 17 days | Mercator paper |
| DNS share of thread time | 70% → 14% with a custom async resolver | Mercator paper |
| Back queues vs threads | ≈ 3× | Mercator paper |
| robots.txt | parse ≥ 500 KiB; cache ≤ 24 h; 5xx ⇒ assume full disallow | RFC 9309; Google docs |
| SimHash near-dup | 64-bit fingerprint, Hamming ≤ 3, ≈ 8 B pages | Manku et al. WWW 2007 |
| Bloom filter sizing | ≈ 9.6 bits/element at 1% FPR, k ≈ 7 | standard formula m/n = −ln p / (ln 2)^2 |

### Diagram ideas
1. **architecture**: the Mercator URL frontier. Prioritizer → front queues F1..Fk (by priority) → biased random selector → back-queue router (host→queue table) → back queues B1..Bn (one host each) → min-heap of next-allowed-time → worker threads → DNS cache / robots cache → Internet. Then parser → URL normalizer → URL-seen (Bloom/disk) → back to the prioritizer, and content-seen (SimHash) → document store.
2. **sequence**: one polite fetch. Worker pops the heap (waits until `t_next(host)`) → DNS cache (hit or miss to the resolver) → robots.txt cache (miss → GET /robots.txt) → GET page (conditional) → 200/304/429 → update `t_next = now + 10 × fetch_time` (or back off on 429) → parse → enqueue new URLs.

### Verified resources
- Videos:
  - [Design a Web Crawler: FAANG Interview Question](https://www.youtube.com/watch?v=6u25GckPhLU). ByteByteGo.
  - [Design a Web Crawler System Design Interview w/ a Ex-Meta Staff Engineer](https://www.youtube.com/watch?v=krsuaUp__pM). Hello Interview.
  - [Bloom Filters - From the First Principles](https://www.youtube.com/watch?v=mItewjU-YG8). Arpit Bhayani. For the URL-seen test.
  - [GoogleBot Crawler Now Uses HTTP/2 to Index the Web …](https://www.youtube.com/watch?v=5_pmFByqoz4). Hussein Nasser. How crawler protocol choices affect origin load.
- Blogs and docs:
  - [How to avoid crawling duplicate URLs at Google scale](https://blog.bytebytego.com/p/how-to-avoid-crawling-duplicate-urls). ByteByteGo.
  - [Bloom Filters](https://arpitbhayani.me/blogs/bloom-filters) and [MinHash - Fast Jaccard Similarity at Scale](https://arpitbhayani.me/blogs/jaccard-minhash). Arpit Bhayani.
  - [How Google interprets the robots.txt specification](https://developers.google.com/search/docs/crawling-indexing/robots/robots_txt). Google.
  - [Crawl budget management for large sites](https://developers.google.com/search/docs/crawling-indexing/large-site-managing-crawl-budget). Google.
- Papers:
  - [Mercator: A scalable, extensible web crawler (Heydon & Najork, 1999)](https://www.cs.cornell.edu/courses/cs685/2002fa/mercator.pdf)
  - [IRLbot: Scaling to 6 Billion Pages and Beyond (WWW 2008)](https://irl.cs.tamu.edu/people/hsin-tsang/papers/www2008.pdf)
  - [Detecting near-duplicates for web crawling (Manku et al., WWW 2007)](https://research.google/pubs/detecting-near-duplicates-for-web-crawling/)
  - Specs: [RFC 9309 Robots Exclusion Protocol](https://www.rfc-editor.org/rfc/rfc9309) · [Space/time trade-offs in hash coding with allowable errors (Bloom, 1970)](https://dl.acm.org/doi/10.1145/362686.362692)

---

## Cross-topic notes for writers
- **Shared lab substrate:** one local Redis plus a small HTTP service covers 8.1 (cache + counter) and 8.2 (Lua token bucket). 8.4 can reuse the 8.2 limiter as its per-host politeness gate, which is a nice callback.
- **Recurring trade-off:** exactness vs coordination.
  - 8.1 accepts lost ID blocks.
  - 8.2 accepts about 0.003–5% error.
  - 8.3 accepts some false negatives inline and catches them async.
  - 8.4 accepts Bloom false positives (some pages never crawled).
  - Make this a stage-level callout.
- **Inclusive language:** use "primary/replica" (GitHub's post uses this) and "allowlist/denylist" (8.3 blocklists).

## Stage 8 reading list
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
