# Stage 6 Research Brief: Essentials at Scale

Stage question: what data structures, protocols and storage primitives let one design survive 100x growth without 100x cost?
Topics: 6.1 Bloom Filters · 6.2 Consistent Hashing · 6.3 Client-server and Communication Protocols · 6.4 Blob Storage and S3 · 6.5 Introduction to Big Data.

Stage-wide notes for the writer:
- The thread through the stage is "do less work per request": a Bloom filter skips disk reads, consistent hashing skips data moves, the right protocol skips handshakes and bytes, presigned URLs skip your servers, and columnar storage skips columns.
- The legacy `watch` lists lean on generic compilation videos ("65 System Design Questions" by Tech With Diagrams and "Everything I'd Learn..." by chalk by garv), reused across topics. Replace them with the topic-specific videos below. The 6.4 read link "Orchestrating Multi-Agent AI Architectures with S3 Files" has nothing to do with blob storage basics; drop it.

---

## 6.1 Bloom Filters

### Must-cover concepts
- **Membership question**: "have I seen X?" You can answer it exactly with a hash set, which costs memory proportional to n × key size. A Bloom filter answers "definitely not" or "probably yes" in about 10 bits per key, whatever the key size.
- **Mechanics**: an m-bit array and k hash functions. Insert sets k bits. Query checks k bits: any 0 means definitely absent, all 1s means maybe present.
- **Asymmetric error**: false negatives are impossible as long as you never clear bits. False positives are tunable. This is why the filter is always a *gate in front of* an exact source of truth, never the truth itself.
- **Sizing formulas**: m = −n·ln p / (ln 2)², which is about 1.44·log₂(1/p) bits per key. Optimal k = (m/n)·ln 2. FPR p ≈ (1 − e^(−kn/m))^k.
- **Double hashing**: you do not need k independent hash functions. gᵢ(x) = h₁(x) + i·h₂(x) matches the asymptotic FPR (Kirsch & Mitzenmacher). The legacy text says "k independent hashes", which overstates the requirement, though the legacy lab already uses double hashing correctly.
- **Overfill**: n is a design-time constant. Past it, FPR climbs toward 1. Fixes are a rebuild, or a *scalable Bloom filter* that chains filters with tighter p (RedisBloom does this).
- **No deletion**: clearing a bit could clear another key's bit and create a false negative. Alternatives: a counting Bloom filter (4-bit counters, so about 4x memory), a **Cuckoo filter** (supports deletion and beats Bloom on space below about 3% FPR), or Ribbon/XOR filters (about 30% smaller, immutable).
- **Hidden cost (missing from legacy)**: each lookup makes k *random* memory accesses. Once the filter is larger than the CPU cache, each access is a cache miss of about 100 ns. Cloudflare measured a large Bloom filter losing to a plain hash table for exactly this reason. Blocked (cache-local) Bloom filters fix it by putting all k bits in one 64-byte cache line.
- **Union and intersection**: OR two same-sized filters to get their union, which is useful for merging. Filters cannot be resized after creation.
- Legacy check: "~9.6 bits/item for 1%, ~14.4 for 0.1%" is correct (9.585 and 14.38). "Zero false negatives" is correct for standard filters.

### First-principles angle
- **Root problem**: the expensive operation (a disk seek, network hop or SSTable read) is wasted when the answer is "not found". In LSM-tree stores (log-structured merge trees, which keep data in many immutable sorted files) a single read may have to check many SSTables.
- **Ground truths**: RAM access about 100 ns; NVMe random read about 100 µs; HDD seek about 10 ms; cross-region round trip about 100 ms. A filter that costs 7 memory probes (under 1 µs) and avoids even 1% of 10 ms disk reads pays for itself many times over.
- **v0**: scan the store on every lookup. Breaks at any size.
- **v1**: in-memory hash set of all keys. For 1B 64-byte URLs that is 64 GB plus pointer overhead, so it does not fit.
- **v2**: Bloom filter at 1% FPR. 1B keys × 9.6 bits ≈ 1.2 GB. 99% of negative lookups now skip disk.
- **v3**: one filter per SSTable or partition (Cassandra, RocksDB), so filters are built once at file-write time, which removes the deletion problem because files are immutable.
- **v4**: when the filter outgrows the cache, switch to blocked Bloom or Ribbon filters, or change the data structure entirely. When deletions are needed, use Cuckoo filters.

### Real-world use cases
- **Cassandra / RocksDB / Bigtable SSTables**: one filter per immutable file, checked before any disk read. Cassandra defaults `bloom_filter_fp_chance` to 0.01, or 0.1 for LeveledCompactionStrategy, and keeps filters off-heap. A 0.01 filter needs about 3x the memory of a 0.1 filter. https://cassandra.apache.org/doc/latest/cassandra/managing/operating/bloom_filters.html. RocksDB defaults to about 10 bits/key, and its Ribbon filter saves about 30% space at 3–4x the CPU cost: https://github.com/facebook/rocksdb/wiki/RocksDB-Bloom-Filter
- **Akamai CDN "one-hit wonders"**: nearly 3/4 of objects were requested only once. Akamai writes an object to its disk cache only on the *second* request, using a Bloom filter to remember the first one, which cuts disk writes sharply. Source summary: https://en.wikipedia.org/wiki/Bloom_filter (it cites Maggs & Sitaraman, "Algorithmic Nuggets in Content Delivery", SIGCOMM CCR 2015).
- **Google Chrome Safe Browsing (historical)**: a local filter of malicious URL prefixes, with a network check only on a positive hit. Same Wikipedia source.
- **Counter-example, Cloudflare**: deduplicating 40M lines with a 128 MiB, 8-hash Bloom filter took about 12 s. A linear-probing hash table of 64-bit hashes took 2.1 s, because Bloom lookups are random memory accesses. Lesson: Bloom filters minimise memory *size*, not memory *accesses*. https://blog.cloudflare.com/when-bloom-filters-dont-bloom/

### Numbers to remember
- 1% FPR → 9.6 bits/key, k=7. 0.1% → 14.4 bits/key, k=10. Each 10x drop in FPR costs about 4.8 extra bits/key (Wikipedia).
- 1B keys at 1% ≈ 1.2 GB. 100M keys ≈ 120 MB.
- Counting Bloom filter: about 4x a plain filter. Ribbon filter: about 7 bits/key for 1% (RocksDB wiki).
- RAM miss about 100 ns, versus SSD read about 100 µs and HDD seek about 10 ms.

### Diagram ideas
1. **workflow**: "read path with a Bloom gate". Nodes: Client → Bloom filter (RAM) → decision "any bit 0?" → [yes] return NOT FOUND immediately; [no] → SSTable / DB on disk → found / false positive. Annotate the latency of each branch (under 1 µs vs about 100 µs–10 ms).
2. **dataflow**: insert and query of "cat" and "dog" into a 16-bit array with k=3, showing a collision that yields a false positive for "fox". Nodes: key → h1, h2, h3 → bit positions → bit array.

### Verified resources
- Videos:
  - [Bloom Filters - From the First Principles](https://www.youtube.com/watch?v=mItewjU-YG8) — Arpit Bhayani
  - [Bloom Filters - Live Coding](https://www.youtube.com/watch?v=UVFnabieyzc) — Arpit Bhayani
  - [Bloom Filters | Algorithms You Should Know #2 | Real-world Examples](https://www.youtube.com/watch?v=V3pzxngeLqw) — ByteByteGo
  - [What are Bloom Filters? - Hashing](https://www.youtube.com/watch?v=bgzUdBVr5tE) — Gaurav Sen
- Blogs and articles:
  - [Bloom Filters](https://arpitbhayani.me/blogs/bloom-filters/) — Arpit Bhayani
  - [When Bloom filters don't bloom](https://blog.cloudflare.com/when-bloom-filters-dont-bloom/) — Cloudflare
  - [RocksDB Bloom Filter wiki](https://github.com/facebook/rocksdb/wiki/RocksDB-Bloom-Filter) — Meta/RocksDB (math, cache-local variant, Ribbon)
  - [Bloom filter (Redis docs)](https://redis.io/docs/latest/develop/data-types/probabilistic/bloom-filter/) — Redis (scalable filters, sizing in practice)
- Papers:
  - [Space/Time Trade-offs in Hash Coding with Allowable Errors](https://dl.acm.org/doi/10.1145/362686.362692) — Bloom, CACM 1970 (original)
  - [Network Applications of Bloom Filters: A Survey](https://www.eecs.harvard.edu/~michaelm/postscripts/im2005b.pdf) — Broder & Mitzenmacher
  - [Less Hashing, Same Performance: Building a Better Bloom Filter](https://www.eecs.harvard.edu/~michaelm/postscripts/rsa2008.pdf) — Kirsch & Mitzenmacher (double hashing)
  - [Cuckoo Filter: Practically Better Than Bloom](https://www.cs.cmu.edu/~dga/papers/cuckoo-conext2014.pdf) — Fan et al., CoNEXT 2014

---

## 6.2 Consistent Hashing

### Must-cover concepts
- **Why `hash(key) % N` fails**: when N changes, a key stays put only if hash mod N equals hash mod N', so going N→N+1 moves about N/(N+1) of all keys. 4→5 moves 80%. For a cache that means a near-total miss storm on the database. For a datastore it means copying almost all data.
- **Ring**: hash both nodes and keys into the same space (the legacy says 0..2³²−1; Cassandra's Murmur3 partitioner uses −2⁶³..2⁶³−1). A key is owned by the first node clockwise. Lookup is a binary search over sorted node positions, O(log V).
- **Minimal movement**: adding one node moves only the keys in the arc it takes over, about K/(N+1). Removing a node hands its arc to the next node clockwise. The work is proportional to the change, not to the dataset.
- **Virtual nodes (vnodes)**: one point per node gives very uneven arcs, because with N random points the largest arc is about ln N / N. Giving each physical node v tokens shrinks the load deviation roughly as 1/√v. vnodes also allow weighting (a bigger box gets more tokens) and spread a failed node's load across many peers instead of one neighbour.
- **Cost of vnodes (missing from legacy)**: each token adds up to 2·(RF−1) ring neighbours, which raises the chance that some range loses availability and slows repair (Cassandra docs). Cassandra 2.x defaulted to 256 random tokens. 3.x+ added a deterministic allocator, and the 4.0 shipped config uses `num_tokens: 16`.
- **Replication on the ring**: store on the owner plus the next RF−1 *distinct physical* nodes clockwise. Dynamo calls this the "preference list". Skipping vnodes of the same host is essential.
- **Alternatives**: rendezvous (highest random weight) hashing scores every node per key, O(N) per lookup, with no ring. Jump consistent hash needs no memory and runs in O(ln N), but buckets must be numbered 0..N−1, so you can only add or remove at the end. Maglev builds a lookup table for O(1) lookups. Bounded-load consistent hashing caps each node at (1+ε)× the average.
- **What it does not solve**: hot keys. One celebrity key still lands on one node. Fixes are replication of hot keys, key salting or splitting, and bounded loads.

### First-principles angle
- **Root problem**: you need a deterministic key→node function that every client can compute without a central lookup, and that changes minimally when membership changes. Node failure is normal: with 1,000 nodes at a 2%/yr disk failure rate you lose a disk roughly every 2 weeks.
- **v0**: one node. Breaks on capacity.
- **v1**: `hash % N`. Works until the first scale-out or failure, then about 100% of keys remap and the cache stampedes.
- **v2**: a central directory (key→node table). Exact, but a bottleneck and single point of failure, and the table grows with keys.
- **v3**: ring with one token per node. Minimal remapping, but skewed load, and one neighbour absorbs a failed node's entire load.
- **v4**: vnodes plus replication to distinct physical nodes. Balanced and fault-tolerant, but many tokens slow repairs, and hot keys remain.
- **v5**: bounded loads (Vimeo, Google) or a deterministic token allocator (Cassandra 4.0). Jump hash suits sharded storage with append-only bucket growth. Maglev suits L4 load balancers.

### Real-world use cases
- **Amazon Dynamo (2007)**: ring plus virtual nodes, a preference list of N distinct hosts, and sloppy quorum. The paper evaluates three partitioning strategies and ends with fixed equal-sized partitions (Q/S tokens per node). https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf
- **Discord**: routes guilds and sessions to Elixir nodes with a consistent hash ring. Ring lookup became the hot path during reconnect storms, taking about 30 s of total lookup after a restart. Storing the ring as shared read-only data (FastGlobal) cut each lookup to 0.3 µs and the total to 750 ms. https://discord.com/blog/how-discord-scaled-elixir-to-5-000-000-concurrent-users
- **Slack real-time messaging**: channel IDs are hashed onto a consistent hash ring of Channel Servers, and a replacement server is ready in under 20 s. Messages are delivered worldwide in about 500 ms. https://slack.engineering/real-time-messaging/
- **Vimeo / Google, bounded loads**: Vimeo put consistent hashing with bounded loads into HAProxy and cut cache bandwidth by almost 8x. https://research.google/blog/consistent-hashing-with-bounded-loads/

### Numbers to remember
- Modulo N→N+1 moves N/(N+1) of keys (80% for 4→5, 99% for 99→100). Ring moves about 1/(N+1).
- Load deviation ≈ 1/√v per node. v=1 is wildly uneven, v=100 is about ±10%, and v=256 is about ±6%. These are rough figures; give them as an order of magnitude.
- Cassandra: 256 tokens (2.x default) → 16 (4.0 config) with the allocator. Each token adds up to 2·(RF−1) neighbours.
- Discord ring lookup: 12 µs per message-passing call → 0.3 µs with shared read-only data.
- Bounded loads: each change moves O(1/ε²) extra keys, and max load is ≤ (1+ε)× the average.

### Diagram ideas
1. **architecture**: ring with nodes A, B, C (3 vnodes each, colour-coded) and keys k1–k5 with clockwise arrows to owners. Second panel: add node D and highlight that only the arc between D and its predecessor moves. Include an RF=3 preference list that skips same-host vnodes.
2. **timeline** (or a two-column dataflow): "modulo vs ring when going 4→5 nodes", showing 80% of 20 sample keys moving under modulo versus about 4 keys under the ring.

### Verified resources
- Videos:
  - [Consistent Hashing and Its Implementation From the First Principles](https://www.youtube.com/watch?v=Jvimt56KPnk) — Arpit Bhayani
  - [Consistent Hashing | Algorithms You Should Know #1](https://www.youtube.com/watch?v=UF9Iqmg94tk) — ByteByteGo
  - [What is CONSISTENT HASHING and Where is it used?](https://www.youtube.com/watch?v=zaRkONvyGr8) — Gaurav Sen
- Blogs and articles:
  - [Consistent Hashing - What It Is and How to Implement It](https://arpitbhayani.me/blogs/consistent-hashing/) — Arpit Bhayani
  - [Consistent Hashing 101: How Modern Systems Handle Growth and Failure](https://blog.bytebytego.com/p/consistent-hashing-101-how-modern) — ByteByteGo
  - [Consistent Hashing: Algorithmic Tradeoffs](https://dgryski.medium.com/consistent-hashing-algorithmic-tradeoffs-ef6b8e2fcae8) — Damian Gryski (ring vs jump vs rendezvous vs Maglev, with benchmarks)
  - [Dynamo architecture (Cassandra docs)](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html) — Apache Cassandra (vnode trade-offs)
- Papers:
  - [Consistent Hashing and Random Trees](https://www.cs.princeton.edu/courses/archive/fall09/cos518/papers/chash.pdf) — Karger et al., STOC 1997
  - [Dynamo: Amazon's Highly Available Key-value Store](https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf) — DeCandia et al., SOSP 2007
  - [A Fast, Minimal Memory, Consistent Hash Algorithm](https://arxiv.org/abs/1406.2294) — Lamping & Veach (jump hash)
  - [Consistent Hashing with Bounded Loads](https://arxiv.org/abs/1608.01350) — Mirrokni, Thorup & Zadimoghaddam

---

## 6.3 Client-server and Communication Protocols

### Must-cover concepts
- **Client-server basics (missing from legacy)**: the client initiates and the server listens on a port. Request/response is a pattern, not a law. Stateless servers let any replica serve any request, which is the precondition for horizontal scaling. Keep-alive and connection pooling amortise handshakes. Most designs come down to the question "who initiates, and how often?"
- **Layering**: IP (best-effort packets) → TCP (reliable, ordered byte stream, congestion control) or UDP (datagrams, nothing else) → TLS (encryption and identity) → HTTP/1.1, /2 or /3 → application formats (JSON, Protobuf) and styles (REST, gRPC, GraphQL).
- **Handshake costs**: TCP takes 1 RTT. TLS 1.2 adds 2 RTT and TLS 1.3 adds 1 RTT, so HTTPS over TCP with TLS 1.3 costs 2 RTT before the first request byte. QUIC combines transport and crypto handshakes into 1 RTT, or 0-RTT on resumption (with replay risk, so only for idempotent requests). At 100 ms RTT, every RTT saved is visible to the user.
- **HTTP evolution**: HTTP/1.1 sends one outstanding request per connection, so browsers open about 6 connections per host. HTTP/2 multiplexes binary-framed streams over one TCP connection and adds HPACK header compression, but one lost TCP packet stalls *all* streams (TCP head-of-line blocking). HTTP/3 runs over QUIC (on UDP), where streams recover independently and connection IDs let a session survive a Wi-Fi→cellular switch.
- **Server push options**: short polling (simple and wasteful), long polling (hold the request until there is data), SSE (Server-Sent Events: one-way server→client over plain HTTP, with auto-reconnect and `Last-Event-ID`), WebSocket (full-duplex after an HTTP Upgrade handshake, RFC 6455), and gRPC bidirectional streaming over HTTP/2. WebRTC handles peer-to-peer media over UDP.
- **API styles**: REST (resources plus HTTP verbs, cacheable GETs), gRPC (Protobuf schema, codegen, HTTP/2 streaming, a good fit for internal service-to-service calls), and GraphQL (the client picks the fields; it needs query depth and cost limits).
- **Stateful connections change scaling**: long-lived WebSocket or SSE connections pin users to servers. You then need connection-aware load balancing, draining on deploy, a pub/sub fan-out tier, and kernel tuning (file descriptors, backlog). The LinkedIn and Slack cases show this.
- **Legacy corrections**:
  - "Binary Protobuf *eliminates* JSON parse/serialize CPU overhead" is wrong. Protobuf still serializes and parses. It *reduces* CPU and bytes, sometimes a lot, but does not remove them. Jira's switch, covered in Arpit's video below, cut CPU about 75%, not 100%.
  - "Unbounded GraphQL nested queries let clients trigger exponential N+1 backend DoS" mixes two problems. N+1 means one query fans out into N resolver calls, a linear multiplier that DataLoader-style batching fixes. Deeply nested or cyclic queries can grow *exponentially* with depth, which query depth and cost limits fix.
  - The legacy problem/solution text puts OFFSET pagination and Idempotency-Key under "protocols". Those are API-design concerns (covered elsewhere) and should get at most a pointer here.
  - The legacy assumption that HTTP/2 fixes HTTP-level but not TCP-level head-of-line blocking is correct, so keep it.

### First-principles angle
- **Root problem**: two processes on different machines must exchange messages across a network that drops, reorders and delays packets, where the speed of light sets a floor of about 70 ms round trip coast-to-coast across the US and about 150 ms across the globe.
- **Ground truths**: a round trip costs tens to hundreds of ms on mobile. Each new connection costs 1–3 RTT. Packet loss on mobile is often 1–2%+. A persistent idle connection costs kernel memory, and TLS adds about 20 KB per connection on the JVM (LinkedIn).
- **v0**: HTTP/1.1 request/response with JSON. Simple, cacheable, debuggable.
- **v1**: the client needs updates, so it polls every 5 s. Most polls return nothing, and polling wastes battery and server capacity at 1M clients.
- **v2**: long polling or SSE. Near-real-time with one-way push, but it pins a connection per client, so you tune the OS and load balancer.
- **v3**: the client also sends a stream of acks or inputs, so move to WebSocket or gRPC bidirectional streams. That needs a gateway tier plus pub/sub to fan out across servers.
- **v4**: on lossy mobile networks TCP head-of-line blocking hurts tail latency, so move to HTTP/3/QUIC. Internally, use gRPC/Protobuf for typed, compact service-to-service calls.

### Real-world use cases
- **LinkedIn Instant Messaging (2016)**: chose SSE over WebSockets for compatibility with plain HTTP across members' networks and reached about 100K persistent connections per node. They had to raise `somaxconn` (the backlog was capped at about 128), raise file descriptors from 30K to 200K, fix a per-connection thread leak and grow the heap from 4 to 16 GB. https://www.linkedin.com/blog/engineering/archive/instant-messaging-at-linkedin-scaling-to-hundreds-of-thousands-
- **Uber RAMEN push platform**: moved from SSE to gRPC bidirectional streaming over QUIC/HTTP/3 (via Cronet). SSE could not ack quickly (acks went out every 30 s, while driver offers expire in about 30 s) and was text-only. Result: p95 connect latency improved at least 45%. Earlier QUIC tests showed 10–30% better tail latency. https://www.uber.com/blog/ubers-next-gen-push-platform-on-grpc/
- **Slack**: WebSocket Gateway Servers in multiple regions, Channel Servers on a consistent hash ring, and Envoy for TLS and load balancing. Tens of millions of connected clients, about 500 ms global delivery. https://slack.engineering/real-time-messaging/
- **Figma multiplayer**: browsers talk to a server cluster over WebSockets, with one server process per open document. https://www.figma.com/blog/how-figmas-multiplayer-technology-works/
- (Optional) **Netflix Pushy**: Netflix's WebSocket proxy fleet. https://netflixtechblog.com/pushy-to-the-limit-evolving-netflixs-websocket-proxy-for-the-future-b468bc0ff658

### Numbers to remember
- Handshakes before the first byte: TCP+TLS1.2 = 3 RTT, TCP+TLS1.3 = 2 RTT, QUIC = 1 RTT (0-RTT on resume). RFCs: TLS 1.3 = RFC 8446, QUIC = RFC 9000, HTTP/3 = RFC 9114, WebSocket = RFC 6455.
- The Google QUIC paper (SIGCOMM 2017) estimated QUIC at about 7% of all Internet traffic.
- Browsers open about 6 concurrent HTTP/1.1 connections per origin.
- About 100K persistent SSE connections per JVM node (LinkedIn). TLS is about 20 KB per connection.
- Uber: gRPC/QUIC gave at least 45% better p95 connect latency. Messages over 1 MB took 20–50 s on 3G, about 5 s with gzip.

### Diagram ideas
1. **sequence**: "handshakes compared" in three lanes (TCP+TLS1.2, TCP+TLS1.3, QUIC), each showing round trips until the first HTTP request, with RTT counts annotated.
2. **sequence**: "polling vs long-poll vs SSE vs WebSocket" between Client and Server over the same 10 s window, showing empty responses, held requests, a single stream and bidirectional frames. Alternative **architecture**: Slack-style push (clients → regional gateway (WS) → pub/sub / channel servers on hash ring → gateway fan-out).

### Verified resources
- Videos:
  - [HTTP/1 to HTTP/2 to HTTP/3](https://www.youtube.com/watch?v=a-sBfyiXysI) — ByteByteGo
  - [Hyper Text Transfer Protocol Crash Course - HTTP 1.0, 1.1, HTTP/2, HTTP/3](https://www.youtube.com/watch?v=0OrmKCB0UrQ) — Hussein Nasser
  - [WebSockets Crash Course - Handshake, Use-cases, Pros & Cons and more](https://www.youtube.com/watch?v=2Nt-ZrNP22A) — Hussein Nasser
  - [What exactly is the HTTP protocol and how to write a new one from scratch?](https://www.youtube.com/watch?v=SzwjnoPI--M) — Arpit Bhayani
  - Also by Arpit Bhayani: [Introduction to RPC](https://www.youtube.com/watch?v=eRndYq8iTio), [Everything you need to know about REST](https://www.youtube.com/watch?v=uFGJVQvR59A), [Jira moved from JSON to Protobuf](https://www.youtube.com/watch?v=roNgG4QVjTU); and Hussein Nasser, [HTTP/2 Critical Limitation that led to HTTP/3 & QUIC](https://www.youtube.com/watch?v=GriONb4EfPY)
- Blogs and articles:
  - [HTTP1 vs HTTP2 vs HTTP3 - A Deep Dive](https://blog.bytebytego.com/p/http1-vs-http2-vs-http3-a-deep-dive) — ByteByteGo
  - [Network Protocols behind Server Push, Online Gaming, and Emails](https://blog.bytebytego.com/p/network-protocols-behind-server-push) — ByteByteGo
  - [HTTP/3: the past, the present, and the future](https://blog.cloudflare.com/http3-the-past-present-and-future/) — Cloudflare
  - [Why gRPC Uses HTTP2](https://arpitbhayani.me/blogs/grpc-http2/) — Arpit Bhayani
  - [HTTP/2 (High Performance Browser Networking)](https://web.dev/articles/performance-http2) — Ilya Grigorik, web.dev
  - [Server-sent events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events) — MDN
- Papers and specs:
  - [The QUIC Transport Protocol: Design and Internet-Scale Deployment](https://research.google/pubs/the-quic-transport-protocol-design-and-internet-scale-deployment/) — Langley et al., SIGCOMM 2017
  - [RFC 9000: QUIC](https://www.rfc-editor.org/rfc/rfc9000) · [RFC 9114: HTTP/3](https://www.rfc-editor.org/rfc/rfc9114) · [RFC 6455: WebSocket](https://www.rfc-editor.org/rfc/rfc6455) · [RFC 8446: TLS 1.3](https://www.rfc-editor.org/rfc/rfc8446)

---

## 6.4 Blob Storage and S3

### Must-cover concepts
- **Blob**: Binary Large OBject, opaque bytes (images, video, backups, logs, Parquet files). **Object storage** keeps blobs in a flat bucket/key namespace with HTTP PUT/GET/DELETE. The "folders" are just key prefixes; the console fakes them.
- **Object vs file vs block storage**: block storage is a raw disk (EBS), file storage is a POSIX filesystem with hierarchy, locks and in-place edits (EFS/NFS), and object storage is whole-object writes with metadata, accessed over HTTP and practically unlimited in size. Objects are immutable: to "edit" one, you rewrite it or create a new version.
- **Why not in the database**: large BLOBs bloat rows and backups, evict hot index pages from the buffer pool (the database's in-memory page cache) and make replicas lag. Instead, store the bytes in S3 and the key plus metadata (owner, size, checksum, content-type) in the database.
- **Internals (the S3-like design)**: a metadata/index service (key → location), a data plane of storage nodes, and placement that spreads shards across drives and Availability Zones (separate data centres within a region). Durability comes from erasure coding: split into k data shards plus m parity shards, and any k recover the object. Background scrubbing and repair complete the picture. Heat management spreads requests across millions of disks to avoid hotspots (Warfield).
- **Consistency**: since December 2020 S3 has had strong read-after-write consistency for all PUTs, DELETEs and LISTs, at no extra cost. Before that, overwrites and LISTs were eventually consistent, which many older tutorials still say.
- **Presigned URLs**: the server, holding credentials, signs a URL scoped to one bucket/key/method with an expiry. The client uploads or downloads directly. Your API stays the *control plane* (authorise, record metadata) and S3 is the *data plane*. Pair with S3 event notifications → SQS/Lambda for post-processing such as thumbnails or virus scans.
- **Multipart upload**: parts of 5 MiB–5 GiB (the last part may be smaller), up to 10,000 parts, uploaded in parallel and retried individually, then a CompleteMultipartUpload call. AWS recommends multipart from about 100 MB. Set a lifecycle rule to abort incomplete uploads, because orphan parts are billed.
- **Performance model**: per *partitioned prefix*, at least 3,500 writes/s and 11,000 reads/s, scaling gradually with 503 SlowDown responses in the meantime. Throughput scales with parallel connections, up to 100 Gb/s per EC2 instance. Small-object latency is about 100–200 ms first-byte, so put CloudFront (a CDN) or a cache in front for hot reads.
- **Security defaults**: buckets are private (Block Public Access). Use short presign expiry, restrict the content-type and length, and validate uploads server-side after the event. Presigned URLs are bearer tokens, so anyone holding one can use it.
- **Storage classes and lifecycle**: Standard → Infrequent Access → Glacier tiers. Hot/warm/cold tiering is the same idea as Facebook's Haystack → f4.
- **Legacy corrections**:
  - "Clients PUT 5 MB–5 GB chunks": the units are MiB/GiB, the last part has no minimum, and there is a 10,000-part limit. Maximum object size is now **48.8 TiB** (about 50 TB) per the current AWS limits page, not the long-quoted 5 TB.
  - "11-nines durability via erasure coding": 11 nines is a *design target* for annual object durability. It comes from erasure coding *plus* spreading across at least 3 AZs, continuous integrity checking and fast repair, not from erasure coding alone. It is not an availability number (S3 Standard availability SLA is 99.9%).
  - "Per-prefix request limits": current docs say 3,500 write and 11,000 read requests/s per partitioned prefix (the older 5,500 GET figure is outdated). Also, `/` is not special: prefixes do not have to end in a slash.
  - "~1.3–1.5x overhead for erasure coding vs 3x replication": fine as a general property (for example 10+4 = 1.4x), but AWS does not publish S3's exact scheme. Present it as typical, not as S3's actual figure.

### First-principles angle
- **Root problem**: the bytes are huge, written once and read many times, and must never be lost. App servers and relational databases are sized for small, mutable, transactional records.
- **Ground truths**: an HDD gives about 120 random IOPS regardless of capacity, and drives are growing (26 TB in 2023, toward 200 TB), so IOPS per TB *falls* every year. Disks fail; bit error rate is about 1 in 10¹⁵. Replicating 3x costs 3x the storage. A 1 GB upload over a 10 Mbps mobile link takes about 14 minutes, so failures mid-transfer are a certainty.
- **v0**: BLOB column in Postgres. Breaks on backups, buffer-pool pollution and replica lag.
- **v1**: local disk on the app server. Breaks on horizontal scaling (which server has the file?) and is lost with the host.
- **v2**: a shared NFS/file server. A single point of failure that runs out of capacity and IOPS.
- **v3**: object store with 3x replication. Durable, but expensive per byte.
- **v4**: erasure coding across AZs at about 1.4–1.5x, plus tiering hot→warm→cold (Haystack → f4).
- **v5**: clients upload directly via presigned multipart, a CDN serves reads, and events drive async processing. The API server never touches the bytes.

### Real-world use cases
- **Amazon S3 at scale**: millions of drives; a single customer's burst served by over a million disks; objects erasure-coded across tens of drives; heat spread to control tail latency. https://www.allthingsdistributed.com/2023/07/building-and-operating-a-pretty-big-storage-system.html. ByteByteGo's summary cites over 350 trillion objects and over 100M requests/s: https://blog.bytebytego.com/p/how-amazon-s3-stores-350-trillion
- **Dropbox Magic Pocket**: an in-house multi-exabyte blob store. Blocks of up to 4 MB are addressed by SHA-256 and grouped into 1 GB buckets. Cells hold about 50 PB raw, each block lives in at least 2 zones, the block index is sharded MySQL, and repair starts after an OSD (object storage device, a storage node) has been offline 15 minutes. https://dropbox.tech/infrastructure/inside-the-magic-pocket
- **Facebook Haystack → f4**: Haystack packed many photos into large files so a read needs one disk seek instead of several metadata lookups. f4 moved *warm* blobs to erasure coding, cutting the effective replication factor from 3.6 to 2.8 or 2.1 for 65+ PB. https://www.usenix.org/legacy/event/osdi10/tech/full_papers/Beaver.pdf · https://www.usenix.org/conference/osdi14/technical-sessions/presentation/muralidhar
- **Backblaze**: open-sourced its Reed-Solomon implementation (17 data + 3 parity shards per "tome"), a clear explainer of erasure coding. https://www.backblaze.com/blog/reed-solomon/

### Numbers to remember
- S3: 11 nines designed durability; 99.9% availability SLA (Standard). At least 3,500 writes and 11,000 reads per second per partitioned prefix; 100–200 ms small-object latency; up to 100 Gb/s per instance.
- Multipart: 5 MiB–5 GiB parts, 10,000 parts, 48.8 TiB maximum object; consider multipart at 100 MB or more.
- Strong read-after-write consistency since December 2020.
- HDD about 120 IOPS; 26 TB drives in 2023 (Warfield).
- Replication 3x vs erasure coding about 1.2–1.5x (f4: 3.6 → 2.1 effective).

### Diagram ideas
1. **sequence**: "presigned multipart upload". Client → API (auth, create upload, sign part URLs) → Client PUTs parts 1..n in parallel directly to S3 (retry part 3) → Client → API: complete → API → S3 CompleteMultipartUpload → S3 event → SQS → worker (thumbnail, scan) → DB metadata row updated.
2. **architecture**: "inside an S3-like store". Front-end/auth → metadata/index service (sharded) → placement → storage nodes in AZ-a/b/c holding k+m shards; background scrubber/repair. Add a CDN in front for reads.

### Verified resources
- Videos:
  - [AWS re:Invent 2024 - Dive deep on Amazon S3 (STG302)](https://www.youtube.com/watch?v=NXehLy7IiPM) — AWS Events
  - [AWS re:Invent 2025 - Deep dive on Amazon S3 (STG407)](https://www.youtube.com/watch?v=S4swTRi1i0w) — AWS Events
  - [The Google File System - Paper Explained](https://www.youtube.com/watch?v=LXhgFAZroG8) — Arpit Bhayani (chunked storage and replication fundamentals)
- Blogs and articles:
  - [Building and operating a pretty big storage system called S3](https://www.allthingsdistributed.com/2023/07/building-and-operating-a-pretty-big-storage-system.html) — Andy Warfield on All Things Distributed
  - [S3-like storage system](https://blog.bytebytego.com/p/design-a-s3-like-storage-system) — ByteByteGo (Alex Xu)
  - [How to upload a large file to S3?](https://blog.bytebytego.com/p/how-to-upload-a-large-file-to-s3) — ByteByteGo
  - [Uploading objects with presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/PresignedUrlUploadObject.html) · [Multipart upload limits](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html) · [Optimizing S3 performance](https://docs.aws.amazon.com/AmazonS3/latest/userguide/optimizing-performance.html) · [Strong read-after-write consistency](https://aws.amazon.com/blogs/aws/amazon-s3-update-strong-read-after-write-consistency/) — AWS
- Papers:
  - [Finding a needle in Haystack: Facebook's photo storage](https://www.usenix.org/legacy/event/osdi10/tech/full_papers/Beaver.pdf) — Beaver et al., OSDI 2010
  - [f4: Facebook's Warm BLOB Storage System](https://www.usenix.org/conference/osdi14/technical-sessions/presentation/muralidhar) — Muralidhar et al., OSDI 2014
  - [Using lightweight formal methods to validate a key-value storage node in Amazon S3](https://www.amazon.science/publications/using-lightweight-formal-methods-to-validate-a-key-value-storage-node-in-amazon-s3) — Bornholt et al., SOSP 2021 (ShardStore)

---

## 6.5 Introduction to Big Data

### Must-cover concepts
- **Definition**: "big" means the data does not fit, or cannot be processed fast enough, on one machine. Start with the single-machine baseline: one box with NVMe and DuckDB or ClickHouse comfortably scans hundreds of GB. The legacy "deleteFirst" makes this point well; keep it.
- **OLTP vs OLAP**: OLTP (online transaction processing) runs many small reads and writes of whole rows by key and wants row storage plus B-tree indexes. OLAP (online analytical processing) runs few queries that scan billions of rows but touch a handful of columns, and wants columnar storage.
- **Columnar storage**: values from one column are stored together, which brings compression (run-length, dictionary, delta encoding), vectorised execution and column pruning. Parquet adds row groups with min/max statistics that let readers skip whole chunks (predicate pushdown).
- **Partitioning and pruning**: lay files out by date, region and so on, for example `s3://lake/events/dt=2026-12-17/`, so a query reads only matching partitions. Small files are a classic failure: Uber's HDFS NameNode buckled under them.
- **Moving compute to data**: MapReduce splits work into map (local, parallel) → shuffle (all-to-all over the network, the expensive part) → reduce. Spark keeps intermediate results in memory across stages (RDDs: resilient distributed datasets, partitions that can be recomputed from lineage).
- **Fault tolerance through determinism**: re-run failed tasks, and launch backup copies of slow tasks ("stragglers", from the MapReduce paper). This only works if tasks are deterministic and side-effect-free.
- **Batch vs stream**: batch processes a bounded dataset with high throughput and simple semantics. Stream processes unbounded events with low latency. Streams need *event time* vs *processing time*, windows, watermarks (an estimate of "no more events before time T") and late-data handling (Dataflow model). **Lambda architecture** runs a batch layer and a speed layer, which means two codebases. **Kappa** uses a single stream pipeline that replays the log, as Jay Kreps argued.
- **Data lake / warehouse / lakehouse**: a lake is cheap object storage of raw files. A warehouse is managed, schema'd, fast SQL. A lakehouse uses open table formats (Iceberg, Delta, Hudi) to add ACID, upserts, time travel and schema evolution on top of S3 files.
- **Sketches**: approximate answers in fixed memory. HyperLogLog estimates distinct counts with standard error 1.04/√m; Count-Min Sketch estimates frequencies and heavy hitters; Theta sketches support set operations. Like the Bloom filter in 6.1, each trades exactness for bounded memory.
- **Legacy corrections**:
  - "Estimate billions of uniques in ~1.5 KB RAM via HyperLogLog" leaves out the error. Flajolet's figure is about 2% standard error with 1.5 KB. Redis uses 12 KB for 0.81%. Meta's Presto default is about 2.3%. Always pair memory with error.
  - The legacy lab uses m=1024 registers, so σ ≈ 3.25%. A "within 3–5%" check will fail a meaningful fraction of runs (|error| > 1σ about 32% of the time). Use m=4096 (σ ≈ 1.6%) or test "within 3σ ≈ 10%".
  - "Columnar compresses 5–10x better than row formats" and "network shuffle is the most expensive stage" are rules of thumb that depend on the data and the job. Phrase them as "often", not as laws.
  - "Kappa vs Lambda" appears without explanation in the legacy text, so define both.

### First-principles angle
- **Root problem**: a question such as "how many unique riders per city last quarter?" touches terabytes to petabytes, while one disk reads about 200 MB/s (HDD) to about 3–7 GB/s (NVMe). Scanning 1 PB at 1 GB/s takes about 11.6 days on one machine, or about 17 minutes on 1,000 machines.
- **Ground truths**: sequential I/O beats random I/O by orders of magnitude. Moving compute to data is cheaper than moving data to compute. Machines fail during long jobs, so expect failures in every large run. Reading fewer bytes beats reading bytes faster: columnar storage, compression and partition pruning.
- **v0**: run the analytics query on the production OLTP primary. It locks and thrashes the buffer pool and hurts checkout.
- **v1**: a read replica or nightly dump into a single-node warehouse. Works up to TBs, but the warehouse cannot scale horizontally and ETL (extract-transform-load) becomes fragile (Uber gen-1 on Vertica).
- **v2**: a data lake on HDFS/S3 in Parquet, queried with Spark, Presto or Hive. Scales to tens or hundreds of PB, but freshness is 24 h, there are no updates, and small files pile up (Uber gen-2).
- **v3**: incremental ingestion from Kafka changelogs plus table formats (Hudi, Iceberg, Delta) with upserts. Freshness falls under 1 hour (Uber gen-3).
- **v4**: stream processing (Flink, Kafka Streams) for minute-level or second-level metrics with event-time windows, plus sketches for distinct counts and top-K in fixed memory.

### Real-world use cases
- **Uber's big data platform**: four generations. Gen 1 was a Vertica warehouse at tens of TB. Gen 2 was a Hadoop/Parquet lake at tens of PB with 24 h latency and snapshot ingestion taking over 20 h on 1,000+ executors. Gen 3 built Hudi for upserts and incremental pulls, cutting latency from 24 h+ to under 1 h at 100+ PB. The gen-4 target was 5–10 min. https://www.uber.com/blog/uber-big-data-platform/
- **Meta, HyperLogLog in Presto**: `APPROX_DISTINCT` is 7x–1,000x faster than exact counting, uses less than 1 MB of memory, and has about 2.3% standard error by default (about 1.6% with 4,096 buckets). https://engineering.fb.com/2018/12/13/data-infrastructure/hyperloglog/
- **Google MapReduce → Dremel**: MapReduce for batch jobs over thousands of commodity machines; Dremel (which became BigQuery) for interactive SQL over nested columnar data, scanning trillion-row tables in seconds. https://static.googleusercontent.com/media/research.google.com/en//archive/mapreduce-osdi04.pdf · https://research.google/pubs/dremel-interactive-analysis-of-web-scale-datasets-2/
- **Netflix and Apache Iceberg**: Netflix created the Iceberg table format to fix Hive tables on S3, where file listing, atomicity and schema evolution broke down. https://netflixtechblog.com/netflix-and-apache-iceberg-c45e2d0b0a5d

### Numbers to remember
- Scan arithmetic: 1 PB at 1 GB/s ≈ 11.6 days on one machine, about 17 min on 1,000.
- HLL standard error = 1.04/√m: m=1024 → 3.25%, m=4096 → 1.6%, m=16384 → 0.81% (Redis, 12 KB).
- Meta Presto HLL: 7x–1,000x speedup, less than 1 MB memory.
- Uber: 100+ PB, 100K vcores; Hudi cut freshness from 24 h+ to under 1 h; Parquet files of 128 MB, targeting over 1 GB.
- S3 data-lake reads: up to 100 Gb/s per instance, terabits per second in aggregate (AWS docs).

### Diagram ideas
1. **dataflow**: "modern data platform". OLTP DBs (CDC, change data capture) and app events → Kafka → (a) stream processor (Flink: windows, watermarks, HLL) → real-time dashboard; (b) object-store lake (Parquet, partitioned by dt, Iceberg/Hudi table) → batch engine (Spark/Presto/Trino) → warehouse/BI. Mark the hot path against the cold path.
2. **workflow**: "MapReduce word count". Input splits → map tasks (local) → shuffle/sort by key across the network (highlighted as most expensive) → reduce tasks → output files; include a straggler and its backup task. Alternative **erd**-style two-panel comparison of a row layout and a column layout of the same 4-column table, with a `SUM(amount)` query reading 1 column instead of 4.

### Verified resources
- Videos:
  - [Hyperloglog and Cardinality Estimation](https://www.youtube.com/watch?v=tOsb-tFoPCg) — Arpit Bhayani
  - [Column vs Row Oriented Databases Explained](https://www.youtube.com/watch?v=Vw1fCeD06YI) — Hussein Nasser
  - [Hyperloglog: Facebook's algorithm to count distinct elements](https://www.youtube.com/watch?v=eV1haPUt0NU) — Gaurav Sen
  - [Martin Kleppmann — Event Sourcing and Stream Processing at Scale](https://www.youtube.com/watch?v=avi-TZI9t2I) — DDD Europe (talk)
  - Optional: [What is Data Pipeline?](https://www.youtube.com/watch?v=kGT4PcTEPP8) — ByteByteGo
- Blogs and articles:
  - [Streaming vs Batch: Two Philosophies of Data Processing](https://blog.bytebytego.com/p/streaming-vs-batch-two-philosophies) — ByteByteGo
  - [EP212: Data Warehouse vs Data Lake vs Data Mesh](https://blog.bytebytego.com/p/ep212-data-warehouse-vs-data-lake) — ByteByteGo
  - [Count Distinct With Minimal Memory - Flajolet Martin Algorithm](https://arpitbhayani.me/blogs/flajolet-martin/) — Arpit Bhayani (HLL's predecessor, from first principles)
  - [Questioning the Lambda Architecture](https://www.oreilly.com/radar/questioning-the-lambda-architecture/) — Jay Kreps, O'Reilly (origin of "Kappa")
  - [Redis new data structure: the HyperLogLog](http://antirez.com/news/75) — antirez
  - [Parquet documentation](https://parquet.apache.org/docs/) — Apache
- Papers:
  - [MapReduce: Simplified Data Processing on Large Clusters](https://static.googleusercontent.com/media/research.google.com/en//archive/mapreduce-osdi04.pdf) — Dean & Ghemawat, OSDI 2004
  - [Resilient Distributed Datasets (Spark)](https://www.usenix.org/system/files/conference/nsdi12/nsdi12-final138.pdf) — Zaharia et al., NSDI 2012
  - [The Dataflow Model](https://research.google/pubs/the-dataflow-model-a-practical-approach-to-balancing-correctness-latency-and-cost-in-massive-scale-unbounded-out-of-order-data-processing/) — Akidau et al., VLDB 2015 (event time, windows, watermarks)
  - [HyperLogLog: the analysis of a near-optimal cardinality estimation algorithm](https://algo.inria.fr/flajolet/Publications/FlFuGaMe07.pdf) — Flajolet et al., 2007
  - Also: [Dremel](https://research.google/pubs/dremel-interactive-analysis-of-web-scale-datasets-2/) (Melnik et al., VLDB 2010); [Kafka: a Distributed Messaging System for Log Processing](https://notes.stephenholiday.com/Kafka.pdf) (Kreps et al., NetDB 2011); [Lakehouse](https://www.cidrdb.org/cidr2021/papers/cidr2021_paper17.pdf) (Armbrust et al., CIDR 2021); [HyperLogLog in Practice](https://research.google/pubs/hyperloglog-in-practice-algorithmic-engineering-of-a-state-of-the-art-cardinality-estimation-algorithm/) (Heule et al., Google, HLL++)

---

## Stage 6 reading list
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
