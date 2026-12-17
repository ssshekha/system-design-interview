# Stage 7 research brief: Real-World Consumer Systems

Scope: 7.1 e-commerce product listing, 7.2 Tinder feed, 7.3 notifications, 7.4 Twitter trends.
Stage spine: consumer systems split a **read path** (precomputed, cached, eventually consistent, built for speed) from a **write/event path** (authoritative, isolated, idempotent). Each topic in this stage reuses earlier primitives: indexes, caches, sharding, queues, stream processing, and probabilistic data structures.

All URLs below were checked with `node scripts/verify-links.mjs research/stage-7.md`. WARN entries are bot-blocked pages on well-known domains (medium.com, netflixtechblog.com, help.x.com, dl.acm.org, careersatdoordash.com, tech.instacart.com). Their existence and titles were confirmed through ByteByteGo articles that cite them.

---

## 7.1 Designing e-Commerce Product Listing

### Must-cover concepts
- **Two kinds of data with opposite physics.** Catalog text (title, description, attributes) changes rarely and is read heavily, so it can be eventually consistent. Price and stock change constantly and must be correct at checkout. Most of the design follows from this split.
- **Product listing page (PLP) vs product detail page (PDP).** A PLP is a search or browse result: query, facets, sort, and pagination. A PDP is a key lookup and very cacheable. Teach them separately.
- **Inverted index.** A map from each token to a posting list of the document IDs that contain it. Explain tokenization, stemming and the analyzer. Relevance comes from TF-IDF or BM25 (term frequency is saturated, and rare terms are weighted up through IDF). Typo tolerance uses fuzzy matching by edit distance.
- **Facets are aggregations, not lookups.** Counts such as "Brand: Nike (213)" come from column-oriented *doc values* and terms aggregations computed over the matched set. That aggregation cost is what eventually overwhelms Postgres.
- **Sync path: CDC instead of dual writes.** With change data capture (CDC), the app writes only to the database, the write-ahead log (WAL) is streamed by Debezium into Kafka, and an indexer updates search. Dual writes (app → DB and app → ES) diverge as soon as one write fails.
- **Near-real-time search.** Elasticsearch makes new writes searchable only after a *refresh*, which defaults to every 1 s, so the index is always slightly stale. An update rewrites the whole document (a Lucene delete plus re-add), which is why high-churn fields hurt.
- **Pagination.** `from+size` makes every shard sort `from+size` hits. Elasticsearch rejects anything past `index.max_result_window` (10,000 by default). Use `search_after` with a point-in-time (cursor/keyset pagination) instead.
- **Inventory correctness.** Read-then-write oversells. Use an atomic conditional decrement (`UPDATE … SET stock = stock-1 WHERE id=? AND stock>0` and check rows-affected = 1), or `SELECT … FOR UPDATE`, or a Redis Lua script. Add **reservations with a TTL** so carts that never pay release their stock.
- **Ranking signals beyond text.** Popularity, conversion and rating. Use a Bayesian average so a product with one 5-star review doesn't outrank one with 4.8 stars from 2,000 reviews.
- **Caching.** Cache PDPs at the CDN or in Redis. Cache popular PLP queries briefly (seconds). Never cache stock as truth.

### Legacy errors and corrections
- *"Postgres FTS until < 50,000 SKUs"* is an arbitrary, far-too-low threshold. Postgres `tsvector` + GIN comfortably handles millions of rows, and Instacart moved its search *from* Elasticsearch *to* Postgres for a catalog of billions of items. The real triggers for a dedicated engine are BM25-style relevance (`ts_rank` has no corpus-level IDF), typo tolerance, synonyms, heavy facet aggregations, and query volume.
- *"Inverted indexes give sub-50 ms multi-facet filtering."* Filtering uses the inverted index, but facet counts use doc values and aggregations. Latency depends on how large the matched set is, so it is not guaranteed.
- *"Deep pagination forces every shard to return 100k docs."* That is the right idea, but by default Elasticsearch refuses the request past 10,000 hits. The fix is `search_after` plus a point-in-time, not tuning the window.
- *Lua snippet:* `tonumber(redis.call('get', k))` errors when the key is missing (nil). Also, Redis replication is asynchronous, so a failover can lose acknowledged decrements and oversell. Redis can act as a gate, but the database must make the final atomic check at order commit (legacy says this, but the code implies Redis is the truth).
- *"Stock counts thrash Lucene segments."* This is directionally right. Be precise: every partial update re-indexes the full document. The fix is to keep only a coarse "in_stock" flag in the index, or join price and availability at query time (Instacart's normalized approach).

### First-principles angle
- **Root problem:** answer "show me relevant, filtered, sorted products" in about 100 ms over millions of items, while never selling stock that doesn't exist.
- **Ground truths:**
  - A B-tree index answers prefix and equality queries but cannot rank "red running shoes" by relevance. `LIKE '%shoe%'` is a full scan.
  - A CDN or Redis cache hit takes about 1 ms, versus 10–100 ms for a cross-service call.
  - Elasticsearch refreshes every 1 s by default, so search is stale by about 1 s at best.
  - A popular item during a flash sale can receive thousands of checkout attempts per second for 100 units. Row-lock contention on that one row is the bottleneck.
  - Shopify's BFCM 2025 peaked at 489M edge requests per minute.
- **v0 → vN:**
  - **v0, one Postgres with `LIKE`:** works for a few thousand SKUs. It breaks on relevance, typos and full scans.
  - **v1, Postgres FTS (GIN on `tsvector`) plus B-tree filters:** good up to millions of rows. It breaks when facet counts over large matched sets and ranking quality become the bottleneck.
  - **v2, a dedicated search engine (ES/OpenSearch) fed by dual writes:** the two stores drift whenever one write fails.
  - **v3, CDC (WAL → Debezium → Kafka → indexer):** gives ordering and replay. The weak points are full re-indexes on price/stock churn and deep pagination.
  - **v4, slow catalog fields in the index with hot price/stock served from the DB or Redis at render time:** the remaining failure is flash-sale contention on one row.
  - **v5, an atomic conditional decrement plus TTL reservations:** can be fronted by a Redis gate or a queue (a "waiting room") to protect the DB, and caches PDPs at the edge.

### Real-world use cases
- **Instacart:** moved search from Elasticsearch to Postgres because price and inventory churn (billions of writes per day) forced full-document re-indexing. Normalized tables cut write load about 10× and made search about 2× faster. [ByteByteGo summary](https://blog.bytebytego.com/p/how-instacart-built-a-search-for), [original post](https://tech.instacart.com/how-instacart-built-a-modern-search-infrastructure-on-postgres-c528fa601d54)
- **DoorDash:** left Elasticsearch for an in-house engine on Lucene. Segment replication (index once, ship segments through S3), separate indexer and searcher tiers, and two-tier indexing (urgent store-closure updates go live immediately, bulk rebuilds run about every 6 h). Results: p99.9 latency down 50%, hardware cost down 75%. [ByteByteGo](https://blog.bytebytego.com/p/how-doordashs-in-house-search-engine), [original](https://careersatdoordash.com/blog/introducing-doordashs-in-house-search-engine/)
- **Shopify:** prepares for BFCM flash-sale traffic with scale tests and game days. In 2025 it peaked at 489M edge requests per minute and ran 14.8 trillion DB queries. It captures changes from its sharded MySQL monolith with Debezium and Kafka CDC. [BFCM readiness](https://shopify.engineering/bfcm-readiness-2025), [CDC post](https://shopify.engineering/capturing-every-change-shopify-sharded-monolith)
- **Amazon Prime Day 2023:** more than 375M items purchased, DynamoDB peaked at 126M requests/s, and CloudFront peaked above 500M HTTP requests per minute. [AWS News Blog](https://aws.amazon.com/blogs/aws/prime-day-2023-powered-by-aws-all-the-numbers/)

### Numbers to remember
- ES `index.max_result_window` = 10,000 ([docs](https://www.elastic.co/guide/en/elasticsearch/reference/current/index-modules.html)).
- ES refresh interval = 1 s by default ([docs](https://www.elastic.co/guide/en/elasticsearch/reference/current/near-real-time.html)).
- Shopify BFCM 2025 peak: 489M requests/min at the edge (≈ 8.15M req/s) and 14.8T DB queries over the weekend.
- Prime Day 2023: DynamoDB peak of 126M req/s.
- Worked calculation: 10M SKUs × 2 KB per indexed document ≈ 20 GB of source. With 1 replica plus index overhead, budget roughly 40–60 GB, which is a small cluster. If 5% of SKUs change price or stock every hour, that is 500k full re-indexes per hour (≈ 140/s), which is why hot fields should leave the index.

### Diagram ideas
1. **architecture: "Catalog vs inventory split."** Nodes: Client, CDN (PDP cache), API, Postgres (catalog plus inventory, the source of truth), Debezium, Kafka, Indexer, Elasticsearch, Redis (hot stock gate). Flows: write → Postgres → WAL → Debezium → Kafka → Indexer → ES. Search query → ES returns IDs → API hydrates price and stock from Redis or Postgres. Checkout → atomic decrement in Postgres.
2. **sequence: "Flash-sale checkout with reservation."** Participants: User, Checkout API, Inventory DB, Payment, TTL sweeper. Steps: reserve (`UPDATE … WHERE stock>0`, 1 row affected), pay, then commit. On payment failure or TTL expiry the sweeper restores stock. Show a second user getting 0 rows affected and a "sold out" response.

### Verified resources
- Videos:
  - [Inverted Index - The Data Structure Behind Search Engines](https://www.youtube.com/watch?v=iHHqnyThrqE) (Arpit Bhayani): posting lists from first principles.
  - [Flash Sale Engineering](https://www.youtube.com/watch?v=-I4tIudkArY) (Shopify Engineering): real flash-sale war stories.
  - [Shopify’s Architecture to Handle the World’s Biggest Flash Sales](https://www.youtube.com/watch?v=MV5Kdwzwcag) (InfoQ): pods, isolation and load testing.
  - [API Pagination: Making Billions of Products Scrolling Possible](https://www.youtube.com/watch?v=14K_a2kKTxU) (ByteByteGo): offset vs cursor pagination.
  - Optional: [Elasticsearch Deep Dive](https://www.youtube.com/watch?v=PuZvF2EyfBM) (Hello Interview), [Turning the database inside out](https://www.youtube.com/watch?v=fU9hR3kiOK0) (Martin Kleppmann, the CDC mindset).
- Blogs:
  - [BM25](https://arpitbhayani.me/blogs/bm25) (arpitbhayani.me): the relevance formula.
  - [Building Better Ratings with Bayesian Averages](https://arpitbhayani.me/blogs/bayesian-average) (arpitbhayani.me): ranking by rating.
  - [Local vs Global Indexes in Partitioned Databases](https://arpitbhayani.me/blogs/how-indexes-work-on-partitioned-and-sharded-data) (arpitbhayani.me): why search fans out to every shard.
  - [Paginate search results](https://www.elastic.co/guide/en/elasticsearch/reference/current/paginate-search-results.html) (Elastic docs).
  - [Postgres Full Text Search](https://www.postgresql.org/docs/current/textsearch.html) (PostgreSQL docs): for the delete-first step.
  - [Debezium PostgreSQL connector](https://debezium.io/documentation/reference/stable/connectors/postgresql.html) (Debezium docs).
- Papers:
  - [Dynamo: Amazon’s Highly Available Key-value Store (SOSP 2007)](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf): the shopping cart as the canonical "always writable" e-commerce requirement.

---

## 7.2 Designing Tinder Feed

### Must-cover concepts
- **The feed is a candidate-generation problem.** Pipeline: filter (distance, age, gender preference, not already swiped, not blocked), then rank (ML or Elo-style desirability), then deliver a small precomputed batch (a "deck").
- **Proximity search.** "Within 50 km" over 2D coordinates. Options:
  - **Geohash:** a Z-order space-filling curve encoded in base32, where a shared prefix means a shared cell.
  - **Quadtree:** adaptive subdivision by density.
  - **Google S2:** a cube projected onto the sphere, cells ordered along a Hilbert curve into a 64-bit ID, with 31 levels (0–30).
  - **Uber H3:** hexagons with 16 resolutions (0–15). Neighbors are equidistant.
  - **R-tree / GiST (PostGIS):** indexes rectangles directly.
- **Boundary problem.** Two points 10 m apart can sit in different cells with no shared prefix, so always query the cell plus its 8 neighbors (geohash) or a covering set of cells (S2 `RegionCoverer`). Then filter by exact haversine distance.
- **Geosharding.** Partition the search index by location, because almost every query is local. Shard size must track population density (Manhattan vs Montana), which is why fixed-size cells are a poor fit.
- **"Already seen" filtering.** Swipe history grows without bound (with billions of swipes per day). Use a per-user Bloom filter or a recent-swipes set. A Bloom filter's false positives only hide an unseen profile, which is acceptable. It has no false negatives, so you never re-show a swiped profile.
- **Swipes are append-only events.** Write them to a log or wide-column store keyed by `(swiper, swipee)`. A match exists when both directions are "right".
- **Race on mutual match.** If A and B swipe right at the same moment, each can check before the other's write lands, giving zero matches or two. Fix this with a canonical pair key `match:{min(A,B)}:{max(A,B)}` created with SETNX or a unique constraint, so exactly one match record is created and the match event is emitted once.
- **Precomputed decks hide latency.** Prefetch 20–50 profiles. The client swipes locally while the next batch is computed in the background.

### Legacy errors and corrections
- *"Adjacent geohash prefixes can be geographically far at boundaries"* is muddled. The real issue runs the other way: **points that are close together can have completely different geohashes** when they sit on opposite sides of a cell edge (worst case: the equator or the prime meridian). Separately, because the Z-order curve jumps, consecutive geohash ranges are not always adjacent in space. Both effects are why 8-neighbor or covering queries are required.
- *"2D coordinates cannot use a single 1D B-tree."* True for a B-tree, but R-trees (GiST in PostGIS) index 2D directly. Space-filling curves are one technique, not the only one.
- *SISMEMBER mutual check* is not atomic. Add the canonical-pair or unique-key fix described above.
- Legacy implies Redis decks are the core of the design. Tinder's documented architecture is **S2-based geosharded Elasticsearch**. Decks or caches can sit in front of it.

### First-principles angle
- **Root problem:** for every swipe session, find a few dozen nearby, eligible, unseen, well-ranked people among about 75M users, in well under 100 ms.
- **Ground truths:**
  - One degree of latitude ≈ 111 km. Geohash length 5 ≈ 4.9 × 4.9 km and length 6 ≈ 1.2 × 0.6 km.
  - S2 level 7 ≈ 45 miles wide and level 8 ≈ 22.5 miles (Tinder's choices).
  - A Bloom filter at a 1% false-positive rate needs about 9.6 bits per element, so 10k swipes ≈ 12 KB per user.
  - Population density varies by more than 1,000× between city and countryside, so uniform shards become hot shards.
- **v0 → vN:**
  - **v0, `SELECT … WHERE haversine(...) < 50` plus `NOT IN (swiped)` on one Postgres:** a full scan with an exploding NOT-IN list. It breaks at about 100k users.
  - **v1, PostGIS GiST index plus a swipes table:** fine for one city. It breaks when global QPS overwhelms one primary.
  - **v2, a single global Elasticsearch index with geo_distance:** every query touches every shard, so latency and cost rise. This is exactly what Tinder hit.
  - **v3, geoshards by S2 cells, with level 7 in sparse areas and level 8 in dense ones:** cells are grouped into balanced containers by a load score, and a query hits only 1–3 shards. The remaining problems are users moving between shards (migration) and consistency.
  - **v4, Kafka keyed by user ID to keep per-user ordering, plus periodic reconciliation with the source of truth:** a precomputed deck, a Bloom filter for seen profiles, and an atomic match creation complete the design.

### Real-world use cases
- **Tinder geosharded recommendations:** moved from one global Elasticsearch index to S2-cell geoshards (multi-index in one cluster). Shards are load-balanced by active users and query volume, with more replicas for busy urban shards. Reported 20× more computations handled. [ByteByteGo](https://blog.bytebytego.com/p/how-tinder-recommends-to-75-million), [Part 1 Sharding Approach](https://medium.com/tinder/geosharded-recommendations-part-1-sharding-approach-d5d54e0ec77a), [Part 2 Architecture](https://medium.com/tinder/geosharded-recommendations-part-2-architecture-3396a8a7efb), [Part 3 Consistency](https://medium.com/tinder/geosharded-recommendations-part-3-consistency-2d2cb2f0594b)
- **Tinder API gateway:** routes "a billion swipes per day". Useful for the scale framing. [ByteByteGo](https://blog.bytebytego.com/p/how-tinders-api-gateway-handles-a)
- **Uber H3:** hexagonal hierarchical index used for supply/demand (surge) and nearby-driver queries. Hexagons have uniform neighbor distance. [Uber blog](https://www.uber.com/blog/h3/), [H3 docs](https://h3geo.org/docs/)
- **Redis GEO:** `GEOADD`/`GEOSEARCH` store a 52-bit geohash as a sorted-set score, so you can build a proximity service with no extra infrastructure. [Redis docs](https://redis.io/docs/latest/develop/data-types/geospatial/)

### Numbers to remember
- About 75M users and billions of swipes per day (ByteByteGo on Tinder).
- S2: 64-bit cell IDs and levels 0–30. Tinder used level 7 (≈ 45 mi) and level 8 (≈ 22.5 mi) ([S2 cells](http://s2geometry.io/devguide/s2cell_hierarchy)).
- H3: 16 resolutions and 122 base cells at resolution 0.
- Geohash precision: 5 characters ≈ 4.9 km cells and 6 characters ≈ 1.2 × 0.6 km.
- Bloom filter: ≈ 9.6 bits per item at 1% FPR. Worked: 1,000 swipes/day × 365 = 365k items ≈ 440 KB per heavy user per year, so cap the window or rotate the filter.

### Diagram ideas
1. **architecture: "Geosharded recommendation path."** Nodes: Mobile app, API gateway, Recs service (abstraction layer that maps location to S2 cover to shard list), Geoshard indices ×3 (NYC level 8, rural level 7), Ranker, Seen-filter (Bloom), Deck cache, Swipe log (Kafka), Match service. Flows: fetch deck → cover cells → query only the overlapping shards → merge → filter seen → rank → cache deck. Swipe → Kafka → swipe store, plus a match check.
2. **sequence: "Mutual right swipe, exactly one match."** Participants: A, B, Swipe API, Swipe store, Match store (unique pair key), Notification. Show concurrent swipes. Both attempt `INSERT match(min,max)`; one succeeds and emits MatchFound, the other gets a duplicate-key error and no event.

### Verified resources
- Videos:
  - [How Redis powers Geospatial Queries using GeoHash Algorithm](https://www.youtube.com/watch?v=rAi1h7dltCk) (Arpit Bhayani).
  - [System Design: TINDER as a microservice architecture](https://www.youtube.com/watch?v=tndzLznxq40) (Gaurav Sen).
  - [Design A Location Based Service (Yelp, Google Places)](https://www.youtube.com/watch?v=M4lR_Va97cQ) (ByteByteGo): geohash vs quadtree vs S2.
  - [H3: Tiling the Earth with Hexagons](https://www.youtube.com/watch?v=ay2uwtRO3QE) (Uber Engineering).
  - Optional: [Bloom Filters - From the First Principles](https://www.youtube.com/watch?v=mItewjU-YG8) (Arpit Bhayani), [Design Tinder](https://www.youtube.com/watch?v=18Fg5Akhkqw) (Hello Interview).
- Blogs:
  - [Proximity service](https://blog.bytebytego.com/p/proximity-service) (ByteByteGo).
  - [Bloom filters](https://arpitbhayani.me/blogs/bloom-filters/) (arpitbhayani.me).
  - [Paper Notes - WTF: The Who to Follow Service at Twitter](https://arpitbhayani.me/blogs/wtf-the-who-to-follow-service-at-twitter) (arpitbhayani.me): candidate generation for people recommendations.
  - [PostGIS spatial indexing](https://postgis.net/workshops/postgis-intro/indexing.html) (PostGIS workshop): the delete-first option.
- Papers:
  - [R-Trees: A Dynamic Index Structure for Spatial Searching (Guttman, 1984)](http://www-db.deis.unibo.it/courses/SI-LS/papers/Gut84.pdf).

---

## 7.3 Designing and Scaling Notifications

### Must-cover concepts
- **Three layers:**
  - **Triggers:** an event bus where producers publish "X happened".
  - **Decision layer:** preferences, opt-outs, quiet hours or delivery-time optimization, frequency caps, dedup and aggregation ("5 people liked your post" instead of 5 pushes), and channel selection.
  - **Delivery:** per-channel workers that call APNs, FCM, SES or SMS providers.
- **Fan-out math.** One celebrity post can trigger 10M+ notifications. Split it into batch jobs, never one request. A topic or broadcast send is a different path from a per-user send.
- **Priority isolation (bulkheads).** Separate queues and worker pools per priority (OTP and security, then transactional, then social, then marketing). Without them, head-of-line blocking delays a 2FA code behind a 10M-message promo.
- **Delivery semantics.** Queues give at-least-once delivery. Make it effectively-once on your side with an idempotency key (`notification_id`) recorded before or atomically with the send. Provider-side collapse keys (`apns-collapse-id`, FCM collapse_key) merge repeats on the device.
- **Provider limits and failures:**
  - Honor 429 and `Retry-After`.
  - Retry with exponential backoff and jitter, capped at N attempts, then send to a dead-letter queue (DLQ).
  - Put a circuit breaker on each provider.
  - Fail over between SMS vendors.
- **TTL and expiry.** "Your driver is here" is worthless after 5 minutes. Drop expired messages rather than delivering them late.
- **Token hygiene.** Device tokens go stale. Remove them when APNs or FCM reports them unregistered (for example APNs 410), otherwise you burn quota.
- **Tracking.** Record sent, delivered, opened and disabled. Feed it back to relevance models; LinkedIn and Reddit both budget notifications per user using ML.

### Legacy errors and corrections
- *Lab check "prove the user receives the notification exactly once"* is not achievable end-to-end. If the provider accepted the message but your acknowledgment was lost, you cannot know whether it was sent. The achievable goal is at-least-once with idempotent dedup on your side, plus provider collapse IDs. Reword the check as "no duplicate dispatch from our system for the same notification_id".
- *"Unhandled vendor 429s trigger infinite retry loops."* True, and the fix needs stating: backoff with jitter, a max attempt count, a DLQ, a per-provider token bucket sized to the published quota, and a circuit breaker.
- The legacy read links (a Medium post and a MagicBell vendor blog) are low-authority. Replace them with the LinkedIn, Uber and Netflix sources below.

### First-principles angle
- **Root problem:** deliver the right message to the right person on the right channel at the right time and frequency (LinkedIn's "5 Rights"), through third-party gateways you don't control, without delaying critical messages or spamming.
- **Ground truths:**
  - FCM's default quota is 600k messages per minute per project. One Android device may receive at most 240 messages/min and 5,000/hour. Collapsible messages allow a burst of 20 per app per device, refilling one every 3 minutes.
  - An APNs payload is limited to 4 KB.
  - Remote calls take 10–100 ms, versus single-digit ms for local state (LinkedIn).
  - Queues redeliver, so duplicates are a certainty, not an edge case.
- **v0 → vN:**
  - **v0, synchronous `send_email()` inside the request handler:** a provider outage makes your API fail.
  - **v1, a single async queue plus workers:** a marketing blast starves OTPs.
  - **v2, priority queues and per-channel pools:** retries now send duplicate texts.
  - **v3, idempotency store plus collapse IDs, backoff, DLQ and circuit breakers:** users still get spammed by 40 likes.
  - **v4, a decision layer with preferences, quiet hours, frequency caps, aggregation, and ML budgeting/channel choice:** the decision layer itself becomes stateful and hot.
  - **v5, partition decision state by user ID (Kafka plus local state, as LinkedIn does with Samza and RocksDB) and replicate across data centers.**

### Real-world use cases
- **LinkedIn Air Traffic Controller (ATC):** almost every notification flows through it. It filters duplicate and expired messages, aggregates, picks the channel, and optimizes delivery time. Built on Samza with Kafka partitioned by member ID and local RocksDB state. Handles more than 1B requests per day. Cut P90 push latency from about 12 s to about 1.5 s and halved member complaints. [LinkedIn Engineering](https://engineering.linkedin.com/blog/2018/03/air-traffic-controller--member-first-notifications-at-linkedin)
- **Uber RAMEN push platform:** three priority buckets (high, medium, low), per-message TTL from seconds up to 30 minutes, per-type dedup (send only the latest), at-least-once delivery, and sequence numbers with acks. Gen 2 handles more than 1.5M concurrent connections and more than 250k messages/s. [Uber blog](https://www.uber.com/blog/real-time-push-platform/)
- **Reddit notification recommender:** a budgeter (per-user daily limit), then retrieval, ranking (P(click), P(upvote), P(comment)), then reranking, on a queue-and-worker infrastructure serving tens of millions of users. [ByteByteGo](https://blog.bytebytego.com/p/how-reddit-delivers-notifications), [Reddit Eng](https://www.reddit.com/r/RedditEng/comments/1kqjhwf/an_indepth_look_at_the_notifications_recommender/)
- **Netflix RENS:** a Rapid Event Notification System that pushes events to devices with prioritization. Mention it only at that level of detail: [Netflix Tech Blog](https://netflixtechblog.com/rapid-event-notification-system-at-netflix-6deb1d2b57d1).

### Numbers to remember
- FCM: 600k msgs/min per project, 240/min and 5,000/h per Android device, and a collapsible burst of 20 refilling 1 per 3 min ([FCM quotas](https://firebase.google.com/docs/cloud-messaging/throttling-and-quotas)).
- APNs: HTTP/2 API with a 4 KB payload ([Apple docs](https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns)).
- LinkedIn ATC: more than 1B requests per day and P90 latency improved from about 12 s to about 1.5 s.
- Uber RAMEN: more than 1.5M connections and more than 250k msgs/s, with TTL ≤ 30 min.
- Worked calculation: a 10M-user campaign at the 600k/min FCM quota takes at least 10M / 600k ≈ 17 minutes. So schedule campaigns, and never put them in the OTP lane.

### Diagram ideas
1. **dataflow: "Notification pipeline with bulkheads."** Nodes: Producers (auth, social, marketing), Event bus, Decision service (prefs, quiet hours, frequency cap, dedup/idempotency store, aggregation), queues P0 (OTP), P1 (transactional/social) and P2 (marketing), per-channel workers (APNs, FCM, SES, SMS), Retry with backoff, DLQ, Tracking/feedback. Show P2 throttled by a token bucket sized to the provider quota.
2. **lifecycle: "Life of one notification."** States: Created → Filtered (dropped: opted out, expired or duplicate) → Scheduled (quiet hours) → Queued → Sending → Sent / Retrying → DLQ → Delivered → Opened, plus an Expired path driven by TTL.

### Verified resources
- Videos:
  - [Designing Notifications Service for Instagram](https://www.youtube.com/watch?v=kIP8L-CSl2Y) (Arpit Bhayani).
  - [How Razorpay Designed and Scaled their Notification System](https://www.youtube.com/watch?v=DQwlmTvs6xA) (Arpit Bhayani).
  - [Build a robust Payments service using Idempotency Keys](https://www.youtube.com/watch?v=m6DtqSb1BDM) (Arpit Bhayani): the idempotency mechanics carry over directly.
  - [Why Idempotency is very critical in Backend Applications](https://www.youtube.com/watch?v=4OuaONkZw1I) (Hussein Nasser).
- Blogs:
  - [Air Traffic Controller: Member-First Notifications at LinkedIn](https://engineering.linkedin.com/blog/2018/03/air-traffic-controller--member-first-notifications-at-linkedin) (LinkedIn Engineering).
  - [Uber’s Real-Time Push Platform](https://www.uber.com/blog/real-time-push-platform/) (Uber Engineering).
  - [Designing robust and predictable APIs with idempotency](https://stripe.com/blog/idempotency) (Stripe).
  - [Sliding Window Rate Limiting](https://arpitbhayani.me/blogs/sliding-window-ratelimiter) (arpitbhayani.me): implementing frequency caps.
  - [FCM throttling and quotas](https://firebase.google.com/docs/cloud-messaging/throttling-and-quotas) (Firebase docs).
- Papers: none canonical. Optionally cite Kleppmann's "Turning the database inside out" talk (above) for the event-log framing.

---

## 7.4 Designing Twitter Trends

### Must-cover concepts
- **"Trending" means anomalous velocity, not volume.** X says its trends surface topics that are popular *now* rather than topics that have been popular for a while or daily ([X Help](https://help.x.com/en/using-x/x-trending-faqs)). Trends are also localized (country or city) and personalized.
- **Pipeline:** tweets → Kafka → extract entities (hashtags, n-grams and named entities, not just #tags) → normalize (case, Unicode, merge variants) → spam/bot filter → windowed counts → score against the topic's own baseline → top-K per location → cache.
- **Windows:**
  - **Tumbling:** fixed, non-overlapping.
  - **Sliding/hopping:** overlapping, for example 1 h windows emitted every 1 min.
  - **Event time vs processing time:** watermarks handle late tweets.
  - **Exponential decay:** an alternative to windows. One float per key, multiplied by e^(−λΔt) on each update.
- **Exact counting first.** A hash map or Redis `ZINCRBY` is exact and fine up to millions of keys. Reach for sketches only when the per-window key count × per-key overhead hurts.
- **Count-Min Sketch (CMS):** a d × w counter grid with d hash functions. It only *overestimates* (never under): the estimate is ≤ true + εN with probability 1 − δ, using w = ⌈e/ε⌉ and d = ⌈ln(1/δ)⌉. A CMS has no list of keys, so you need a **min-heap of size K** alongside it to remember candidates. CMS sketches add together, so per-minute sketches can be merged into hourly ones.
- **Alternatives:** Misra-Gries and Space-Saving keep K counters with deterministic error bounds. HeavyKeeper powers Redis `TOPK`.
- **Scoring:**
  - z-score (C − μ)/σ against a per-topic baseline, or the ratio of current to expected count, with smoothing (add-k) so tiny baselines don't explode.
  - The Poisson-based variant treats expected count = baseline rate × window.
  - Instagram's trending post scored "observed vs expected" in a KL-divergence-like way.
- **Abuse resistance.** Count unique users, not tweets. Down-weight new or low-reputation accounts. Cap each user's contribution. Use a HyperLogLog per topic for distinct-user counts.
- **Serving.** Precompute top-K per location every N seconds and store it in a cache. Reads never touch the stream.

### Legacy errors and corrections
- *Z-score formula with no guard.* For a brand-new hashtag σ ≈ 0, so Z → ∞ and every typo trends. Require minimum support (for example ≥ 50 unique users), smooth the baseline, or use a Poisson or ratio score.
- *"CMS + Min-Heap ranks burst anomalies."* A CMS only estimates counts, and its overestimation bias inflates rare keys. Burst detection needs a baseline per key, either a second, longer-window sketch or a stored history for heap candidates only. Spell out this two-stage design.
- *"Exact heavy-hitter tracking requires O(U) memory"* is true for exact counts of every key. But approximate heavy hitters with deterministic guarantees need only O(1/ε) counters (Misra-Gries / Space-Saving), so CMS is not the only option.
- *"Track < 100k hashtags → exact Redis sorted set"* has the right spirit, but the threshold is conservative. A 1M-member ZSET is roughly 100 MB of RAM, which is still trivial.
- The legacy read links (systemdesignhandbook and techinterview.coach) are low-authority. Replace them with the papers and docs below.

### First-principles angle
- **Root problem:** out of hundreds of millions of posts a day, find in near-real-time the handful of topics whose rate *suddenly* exceeds their normal rate, per location, in a way bots can't game.
- **Ground truths:**
  - About 500M tweets per day ≈ 6k/s on average, with spikes several times higher. This is the widely cited figure; treat it as an order-of-magnitude.
  - An exact map uses about 50–100 B per key, so 10M keys ≈ 0.5–1 GB per window per location.
  - CMS with ε = 0.001 and δ = 0.01 gives w = 2,719 and d = 5, about 13.6k counters ≈ 54 KB, independent of the number of keys.
  - Counts are skewed (Zipf-like), so a few keys dominate and the long tail is huge.
- **v0 → vN:**
  - **v0, `SELECT tag, COUNT(*) … GROUP BY tag ORDER BY count DESC LIMIT 10` on the tweets table:** the scan cost grows with all tweets, and evergreen tags win.
  - **v1, streaming exact counters in Redis ZSETs with hourly windows:** fast, but #news is permanently #1. Volume is not velocity.
  - **v2, per-key baseline (previous 7 days, same hour) and a ratio or z-score:** small tags blow up and bots game it.
  - **v3, minimum support, unique-user counting (HLL), and reputation weighting:** memory explodes across thousands of locations × windows × keys.
  - **v4, a CMS plus top-K heap (or Space-Saving / Redis TOPK) per location-window, with mergeable minute sketches and a sliding window built from buckets:** precompute and cache the result, and add human or ML policy review for the final list.

### Real-world use cases
- **Twitter Summingbird:** Twitter's hybrid batch and streaming counting framework (Storm plus Hadoop), designed for exactly this kind of aggregate that is "approximately right now, exact later", using monoid-mergeable aggregates such as CMS and HLL. [VLDB 2014 paper](http://www.vldb.org/pvldb/vol7/p1441-boykin.pdf), [Twitter blog](https://blog.x.com/engineering/en_us/a/2013/streaming-mapreduce-with-summingbird)
- **Twitter Heron:** the stream processor that replaced Storm at Twitter for real-time analytics. [SIGMOD 2015](https://dl.acm.org/doi/10.1145/2723372.2742788)
- **Instagram trending (2015):** compared observed counts against expected counts from history to surface sudden popularity, and limited per-user contribution to resist spam. [Instagram Engineering](https://medium.com/instagram-engineering/trending-on-instagram-b749450e6d93). This page was bot-blocked during research, so the writer should keep claims to that level of detail.
- **Redis TOPK / CMS modules:** production-grade HeavyKeeper top-K and Count-Min Sketch as commands (`TOPK.ADD`, `CMS.INCRBY`). [Top-K docs](https://redis.io/docs/latest/develop/data-types/probabilistic/top-k/), [CMS docs](https://redis.io/docs/latest/develop/data-types/probabilistic/count-min-sketch/)

### Numbers to remember
- CMS sizing: w = ⌈e/ε⌉ and d = ⌈ln(1/δ)⌉. With ε = 0.1% and δ = 1%, that is 2,719 × 5 ≈ 54 KB (Cormode & Muthukrishnan).
- HyperLogLog: about 12 KB per counter with ≈ 0.81% standard error (Redis implementation), for unique users per topic.
- Bloom/HLL/CMS are all mergeable, so per-minute sketches roll up into hours.
- Worked calculation: 6k tweets/s × 3 entities = 18k increments/s, trivial for one Redis instance (about 100k+ ops/s). The pressure is cardinality × locations × windows, not throughput.

### Diagram ideas
1. **dataflow: "Trend detection pipeline."** Nodes: Tweet ingest, Kafka (partitioned by topic key), Entity extractor/normalizer, Bot/abuse filter, Windowed counter (CMS per minute bucket + top-K heap, HLL unique users), Baseline store (7-day per-hour rates), Scorer (smoothed ratio / z-score with min support), Trends cache per location, Trends API.
2. **timeline: "Evergreen vs breaking tag."** A 24 h timeline comparing #news (high, flat) with #earthquake (near zero, then spiking). Annotate where the raw-count ranking and the velocity ranking diverge.

### Verified resources
- Videos:
  - [System Design Interview - Top K Problem (Heavy Hitters)](https://www.youtube.com/watch?v=kx-XDoPjoHw) (System Design Interview): the canonical CMS plus batch-reconcile design.
  - [Data Structures for Big Data in Interviews - Bloom Filters, Count-Min Sketch, HyperLogLog](https://www.youtube.com/watch?v=IgyU0iFIoqM) (Hello Interview).
  - [Hyperloglog and Cardinality Estimation](https://www.youtube.com/watch?v=tOsb-tFoPCg) (Arpit Bhayani): unique-user counting.
  - [Windowing and Watermarks in Flink](https://www.youtube.com/watch?v=j1Ud8blbMKo) (Confluent).
  - Optional: [Top-K System Design Interview Breakdown](https://www.youtube.com/watch?v=y-tA2NW4LNY) (Hello Interview).
- Blogs:
  - [Time Series Smoothing for Anomaly Detection](https://arpitbhayani.me/blogs/ts-smoothing) (arpitbhayani.me): baselines.
  - [Space-Efficient Counting - Exploring Morris' Algorithm](https://arpitbhayani.me/blogs/morris-counter) (arpitbhayani.me): approximate counting.
  - [Flink Windows](https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/windows/) (Apache Flink docs).
  - [Redis Top-K](https://redis.io/docs/latest/develop/data-types/probabilistic/top-k/) (Redis docs).
- Papers:
  - [An improved data stream summary: the count-min sketch and its applications (Cormode & Muthukrishnan, J. Algorithms 2005)](https://doi.org/10.1016/j.jalgor.2003.12.001).
  - [Efficient Computation of Frequent and Top-k Elements in Data Streams (Metwally et al., Space-Saving)](https://www.cs.ucsb.edu/sites/default/files/documents/2005-23.pdf).
  - [HeavyKeeper: An Accurate Algorithm for Finding Top-k Elephant Flows (USENIX ATC 2018)](https://www.usenix.org/conference/atc18/presentation/gong).

---

## Stage 7 reading list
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
