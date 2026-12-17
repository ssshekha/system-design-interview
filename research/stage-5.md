# Stage 5 Research Brief: Resiliency (Fault Tolerance and Recovery)

Stage question: *Hardware, networks and dependencies fail partially and all the time. How do we stop one slow or dead node from taking the whole system down, and how do we get back to a correct state afterwards?*

Topics (from `legacy/stage-5.json`): **5.1 Load Balancers · 5.2 Circuit Breakers · 5.3 Data Redundancy and Recovery · 5.4 Leader Election for auto-recovery**.

How they connect: a load balancer routes **around** dead nodes (5.1). A circuit breaker stops **slow** nodes from spreading their failure to callers (5.2). Redundancy and backups make sure that **lost** nodes do not mean lost data (5.3). Leader election promotes a replacement **automatically and safely**, so there is only ever one writer (5.4). One incident ties all four together: GitHub on 21 Oct 2018. A 43-second partition led to a Raft-based failover across regions and then 24 h 11 min of degraded service. It works well as a stage-level hook.

General notes for writers:
- The legacy content is dense but terse. Its videos come from small channels (ByteMonk, Mizu, System Dost, Tech With Diagrams, Aarchi Gandhi), and every "read" link is the generic System Design Primer. Replace them all with the verified resources below.
- Use leader/follower and primary/replica throughout. Some quoted sources (GitHub 2018, Kubernetes flags) say "master". Paraphrase them instead of quoting.

---

## 5.1 Load Balancers

### Must-cover concepts
- **What a load balancer (LB) is**: a component with one stable address, called a VIP (virtual IP), that spreads requests across a pool of backends. It also hides backend churn: deploys, crashes and autoscaling. It is the first resiliency tool, because a health-checked pool turns a dead server into slightly less capacity instead of an outage.
- **L4 vs L7**:
  - **L4** (transport layer, TCP/UDP) looks only at the 5-tuple (source/destination IP and port, protocol). It forwards packets or whole connections and never sees HTTP. Implementations include NAT, DSR (direct server return, where responses skip the LB) and IP-in-IP or GUE encapsulation.
  - **L7** (application layer, HTTP/gRPC) terminates TLS, parses requests and can route by path, header or cookie. It can retry, rewrite and balance per request, so one long-lived HTTP/2 connection's streams can be spread across backends. It costs more CPU per request.
  - **Correction to legacy**: "L4 routes packets at kernel/XDP speed" describes specific designs like Katran and Unimog. It is not a property of L4. HAProxy or NGINX in TCP mode are user-space L4 proxies.
- **Algorithms** and when each fails:
  - Round robin and weighted RR: fine when requests cost about the same.
  - Least connections or least outstanding requests: good for mixed request costs and WebSockets.
  - Latency-aware or EWMA (exponentially weighted moving average of latency).
  - **Power of two random choices (P2C)**: pick 2 backends at random and send to the less loaded one. Mitzenmacher showed the maximum load drops exponentially compared with one random choice, and P2C avoids the herd effect when many LBs share stale load data.
  - Consistent or rendezvous hashing: for stickiness and cache affinity.
  - Legacy misses P2C and the **distributed-LB problem**: with N LB instances, each one sees only its own connections, so least-connections works from a partial view (Dropbox Bandaid post).
- **Health checks**:
  - Active probes (`/healthz`) vs passive outlier detection (eject after N consecutive 5xx; Envoy's `consecutive_5xx`).
  - Shallow (liveness) vs deep (dependency) checks. AWS's guidance: a deep check that fails on a shared dependency can take the **whole fleet** out of rotation at once. Fail open when all hosts look unhealthy.
- **Connection draining and slow start**: on deregistration, stop new requests but let in-flight ones finish. The AWS ALB default deregistration delay is 300 s. Slow start ramps a new or cold instance up gradually.
- **Session stickiness**: why it hurts balancing and failover, and why to prefer stateless backends with session state in Redis or a database.
- **The LB is itself a single point of failure (SPOF)**. The ways out:
  - active/passive pair with a floating IP (VRRP/keepalived);
  - ECMP (equal-cost multi-path) routing: several L4 nodes announce the same VIP over BGP and routers spread flows by hash;
  - anycast, where the same IP is announced from many sites;
  - DNS/GSLB (global server load balancing) across regions.
  - **The standard layered design**: DNS/anycast → L4 tier (ECMP, stateless, consistent hashing) → L7 proxy tier → services.
- **Consistent hashing at L4**: needed so a TCP flow keeps reaching the same L7 proxy when L4 nodes are added or removed. This is why Maglev, Katran and GLB all use consistent or rendezvous hashing plus connection tracking.
- **Client-side load balancing** (gRPC, service mesh sidecars) as the alternative to a central hop.

### First-principles angle
- **Root problem**: one machine has finite capacity and fails independently. Clients need one stable name while the set of healthy machines behind it keeps changing.
- **Ground truths**:
  - A single LB node is bounded by its NIC and CPU. Google reports one Maglev machine can saturate a 10 Gbps link with small packets.
  - Request cost varies by 10–1000× (a cache hit vs a report query).
  - Health information is always stale by at least one probe interval.
  - By Little's Law, concurrency = throughput × latency, so a backend that slows down accumulates in-flight requests.
- **Evolution v0 → vN**:
  - **v0** DNS A-record pointing to one server. *Breaks*: deploys cause downtime, and a crash takes everything down; DNS TTL caching makes failover take minutes.
  - **v1** DNS round robin across 3 servers. *Breaks*: clients cache dead IPs, and nothing health-checks.
  - **v2** one L7 proxy (NGINX/HAProxy) with round robin and health checks. *Breaks*: the proxy is a SPOF, and RR piles slow requests onto busy servers (p99 explodes).
  - **v3** active/passive proxy pair with VRRP, least-outstanding-requests or P2C, outlier ejection and draining. *Breaks*: one active box caps throughput, around 10 Gbps per node.
  - **v4** ECMP/BGP L4 tier with consistent hashing in front of a scaled-out L7 tier, then anycast/GSLB across regions. *Breaks*: rehashing on L4 changes resets flows. This is fixed with connection tracking and "second chance" forwarding (GLB) or daisy-chaining (Unimog).
- **Validate**:
  - Run a load test with a heavy-tailed request mix and compare p99 for RR vs least-requests vs P2C.
  - Kill a backend mid-test: the error rate should only blip for about one health-check interval × the unhealthy threshold.
  - Kill an LB node: there should be no client-visible outage beyond the connections on that node.

### Real-world use cases
1. **Google Maglev** (NSDI 2016). A software network LB on commodity Linux, serving Google traffic since 2008. ECMP spreads packets across Maglev machines, and Maglev's consistent hashing plus connection tracking keeps flows stable. https://research.google/pubs/maglev-a-fast-and-reliable-software-network-load-balancer/
2. **Meta Katran**. Gen 1 was built on the IPVS kernel module and ran for more than 4 years. Gen 2 uses XDP and eBPF so the L4 LB can run on the same hosts as backends. VIPs are announced via ExaBGP plus ECMP, with IP-in-IP encapsulation so backends reply directly to the client. https://engineering.fb.com/2018/05/22/open-source/open-sourcing-katran-a-scalable-network-load-balancer/
3. **GitHub GLB Director**. A stateless director tier built on DPDK, using rendezvous hashing to pick a primary and secondary proxy. Packets get a "second chance" so proxies can drain without breaking connections. https://github.blog/2018-08-08-glb-director-open-source-load-balancer/
4. **Cloudflare Unimog**. An XDP-based L4 LB that runs on every edge server and is integrated with DDoS mitigation (l4drop). The post compares it explicitly with Maglev, Katran and GLB. https://blog.cloudflare.com/unimog-cloudflares-edge-load-balancer/
5. (Algorithm angle) **Dropbox Bandaid**. Explains why RR and least-connections mis-balance when request costs differ and many LB instances act independently. Dropbox moved to real-time server load feedback. https://dropbox.tech/infrastructure/enhancing-bandaid-load-balancing-at-dropbox-by-leveraging-real-time-backend-server-load-information

### Numbers to remember
- One Maglev machine saturates **10 Gbps** with small packets (Google Maglev page).
- AWS ALB `deregistration_delay` defaults to **300 s**. The algorithm options are `round_robin` (default), `least_outstanding_requests` and `weighted_random` (AWS target group docs).
- Envoy enables circuit-breaker style limits by default, for example **1024 connections per cluster** (Envoy docs).
- Detection time ≈ probe interval × unhealthy threshold. For example, 10 s × 3 = up to 30 s of traffic sent to a dead host, which is why passive ejection matters.
- Worked example: 3 backends of 1000 RPS each give 3000 RPS. To survive the loss of one at peak, run at ≤ 2/3 utilisation, i.e. N+1 headroom (2000 RPS peak).

### Diagram ideas
- **architecture**: "Layered load balancing". Nodes: Client → DNS/Anycast → Router (ECMP) → L4 LB ×3 (consistent hash) → L7 proxy ×3 (TLS termination, routing, health checks) → Service pool A/B, plus a "health checker" node with dashed probe edges. Explain why each layer exists and its failure domain.
- **sequence**: "Health check ejection and connection draining". LB → B1/B2/B3 probes; B2 fails 3 probes and is marked down; new requests go to B1/B3; for a deploy, B3 is set to draining, in-flight requests finish, it is deregistered, the new version slow-starts.

### Verified resources
- Videos:
  - [What are L4 Load Balancers and how do they work?](https://www.youtube.com/watch?v=RcarDmgWezY) — Arpit Bhayani
  - [How Google designed their Highly Available Load Balancers using Anycast](https://www.youtube.com/watch?v=WjT253DBlXk) — Arpit Bhayani
  - [Load balancing in Layer 4 vs Layer 7 with HAPROXY Examples](https://www.youtube.com/watch?v=aKMLgFVxZYk) — Hussein Nasser
  - [Top 6 Load Balancing Algorithms Every Developer Should Know](https://www.youtube.com/watch?v=dBmxNsS3BGE) — ByteByteGo
  - Extra: [Load Balancers are not Magic - Dissecting Atlassian Outage](https://www.youtube.com/watch?v=KwGyA6B7qrI) — Arpit Bhayani
- Blogs and articles:
  - [Load Balancing in the Datacenter](https://sre.google/sre-book/load-balancing-datacenter/) — Google SRE book (subsetting, weighted round robin, lame-duck state)
  - [Implementing health checks](https://aws.amazon.com/builders-library/implementing-health-checks/) — Amazon Builders' Library (shallow vs deep checks, fail-open)
  - [EP47: Common Load-balancing Algorithms](https://blog.bytebytego.com/p/ep47-common-load-balancing-algorithms) — ByteByteGo (free)
  - [NGINX and the "Power of Two Choices" Load-Balancing Algorithm](https://www.f5.com/company/blog/nginx/nginx-power-of-two-choices-load-balancing-algorithm) — F5/NGINX; plus [The power of two random choices](https://brooker.co.za/blog/2012/01/17/two-random.html) — Marc Brooker (simulation of P2C vs stale load info)
- Papers:
  - Maglev, NSDI 2016: https://www.usenix.org/conference/nsdi16/technical-sessions/presentation/eisenbud
  - Mitzenmacher, *The Power of Two Choices in Randomized Load Balancing* (PhD thesis): https://www.eecs.harvard.edu/~michaelm/postscripts/mythesis.pdf

---

## 5.2 Circuit Breakers (with timeouts, retries, backoff and jitter, and bulkheads)

### Must-cover concepts
- **The failure mode being prevented is slowness, not errors**. A dependency that fails fast is cheap. One that hangs holds a thread or connection for the full timeout. Use Little's Law: in-flight = RPS × latency. At 1000 RPS × 50 ms = 50 in-flight. If latency jumps to 2 s, you need 2000 in-flight. A 200-thread pool then caps you at 100 RPS, the caller queues and dies, and *its* callers follow. That is a **cascading failure**.
- **Timeouts first**. Set them per call from the downstream's latency percentiles. AWS picks an acceptable false-timeout rate, such as 0.1%, and uses the matching percentile (p99.9). Set connect and request timeouts separately, and use **deadline propagation** so callers do not keep working on requests whose client has already given up.
- **Retries** help only for transient faults, and **multiply load**:
  - **Correction to legacy**: legacy says "3–10×". With 3 tries at each layer of a 5-deep stack, the database sees **3^5 = 243×** load (AWS Builders' Library). Retry at one layer only.
  - Retry only **idempotent** operations, or use idempotency keys.
  - Add retry budgets, for example a token bucket that allows retries ≤ 10% of requests (Marc Brooker).
- **Exponential backoff with jitter**. Full jitter is `sleep = random(0, min(cap, base · 2^attempt))`. **Legacy omits the `cap`**: without it, attempt 20 sleeps for days. AWS compared full, equal and decorrelated jitter. Full jitter cut client work by more than half compared with un-jittered backoff.
- **Circuit breaker state machine** (Nygard, *Release It!*; popularised by Fowler):
  - **CLOSED**: count failures and slow calls in a rolling window, by count or by time.
  - **OPEN**: fail immediately and serve a fallback, for a cool-down period.
  - **HALF-OPEN**: allow a few trial calls. Success closes the breaker; failure re-opens it.
  - Parameters (Shopify Semian): `error_threshold`, `error_timeout`, `half_open_resource_timeout`, `success_threshold`.
  - Other parameters (resilience4j): failure-rate %, slow-call-rate %, minimum number of calls, window size.
- **Bulkheads** (isolation): separate thread pools or semaphores per dependency, so one bad dependency cannot use up every worker. Hystrix offered thread isolation and semaphore isolation.
- **Fallbacks are dangerous**. AWS advises avoiding fallback logic that is rarely exercised, because it is untested and can create a new load pattern. Prefer static stability, failing fast, or serving stale cached data. Teach this nuance; legacy presents fallback as always good.
- **Load shedding and adaptive concurrency** on the server side are the complement to client-side breakers: the server rejects work early (HTTP 429/503) when overloaded. Examples are Netflix `concurrency-limits` and the AWS load shedding article.
- **Metastable failure** (HotOS 2021): retries can keep a system overloaded even after the trigger is gone. This is why breakers and backoff are needed and not just capacity.
- **Library landscape**: Netflix Hystrix is in **maintenance mode**, and Netflix recommends resilience4j or adaptive approaches. Other options are Polly (.NET), Semian (Ruby) and Envoy (mesh). Note that Envoy's "circuit breaking" is really concurrency or connection limits plus outlier detection, not a three-state breaker.

### First-principles angle
- **Root problem**: a caller's resources (threads, sockets, memory) are finite and shared across all dependencies. Waiting is not free. A slow dependency turns into the caller running out of resources.
- **Ground truths**:
  - Little's Law (L = λW).
  - Availability multiplies across dependencies: 30 dependencies at 99.99% each gives 99.99^30 ≈ **99.7%**, about 2+ hours of downtime a month (Hystrix wiki).
  - Retry amplification is multiplicative across layers (243×).
  - Synchronised clients produce load spikes in lockstep (thundering herd).
- **Evolution**:
  - **v0** a plain blocking call with no timeout. *Breaks*: a hung dependency holds threads forever.
  - **v1** a timeout. *Breaks*: under brownout, every request still pays the full timeout. At 2 s timeouts, a 200-thread pool gives 100 RPS max.
  - **v2** retries. *Breaks*: amplification and synchronised retry waves keep the dependency down.
  - **v3** capped exponential backoff, full jitter and a retry budget. *Breaks*: callers still spend resources probing a dependency that is clearly dead.
  - **v4** a circuit breaker (fail fast) plus bulkheads per dependency. *Breaks*: a bad threshold causes flapping, and an untested fallback may itself overload something.
  - **v5** server-side load shedding or adaptive concurrency, deadlines propagated end to end, and chaos tests.
- **Validate**:
  - Fault-inject latency (not just errors) into one dependency.
  - Assert that caller thread-pool use stays flat, other endpoints keep their SLO (bulkhead), and the breaker opens within the window and recovers through half-open.
  - Count downstream calls to show the amplification is ≤ the retry budget.

### Real-world use cases
1. **Netflix Hystrix**. Started in 2011 by the Netflix API team. Tens of billions of thread-isolated and hundreds of billions of semaphore-isolated calls per day. Bulkheads, breakers and fallbacks. https://github.com/Netflix/Hystrix/wiki and the 2012 post https://netflixtechblog.com/fault-tolerance-in-a-high-volume-distributed-system-91ab4faae74a
2. **Shopify Semian**. "Your Circuit Breaker is Misconfigured" (2020). A worked model shows how a bad `error_timeout` or `half_open_resource_timeout` lets a single slow resource cut throughput tenfold, and how to tune each parameter. https://shopify.engineering/circuit-breaker-misconfigured
3. **AWS (Amazon Builders' Library)**. Timeouts from percentiles, single-layer retries, the 243× example, and token-bucket retry throttling in AWS SDKs. https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/
4. **PayPal thundering herd** (Arpit's video breakdown, linked below). Retries that hit a recovering service in sync, and how jitter and backoff fixed it.

### Numbers to remember
- 3 retries × 5 layers = **243×** load on the bottom tier (AWS).
- 99.99% ^ 30 dependencies ≈ **99.7%** availability, about 3 M failures per 1 B requests (Hystrix wiki).
- Choose timeouts at a target false-timeout rate, for example **0.1% → p99.9** (AWS).
- Full jitter cut total client calls by **more than half** compared with no jitter (AWS Architecture blog).
- Worked example: a 200-thread pool and a dependency latency of 50 ms → 2 s gives a max throughput drop of 4000 → 100 RPS.

### Diagram ideas
- **lifecycle**: "Circuit breaker states". CLOSED → OPEN (failure rate or slow-call rate > threshold over ≥ min calls) → HALF-OPEN (after `error_timeout`) → CLOSED (≥ `success_threshold` successes) or back to OPEN (any failure). Annotate what each state does to traffic.
- **sequence** or **dataflow**: "Retry amplification across layers". Client → API → Service → Repository → DB, each retrying 3×, with counts 1 → 3 → 9 → 27 → 81 → 243 at the DB. Contrast it with retries only at the edge, with a jittered schedule.

### Verified resources
- Videos:
  - [How to safely and gracefully handle timeouts in a microservices](https://www.youtube.com/watch?v=Hxja4crycBg) — Arpit Bhayani
  - [Thundering Herd Problem and How not to do API retries](https://www.youtube.com/watch?v=8sTuCPh3s0s) — Arpit Bhayani
  - [How PayPal Beat the Thundering Herd Problem and Fixed Their Architecture](https://www.youtube.com/watch?v=pFBCgFzS2W8) — Arpit Bhayani
  - [Top 7 Most-Used Distributed System Patterns](https://www.youtube.com/watch?v=nH4qjmP2KEE) — ByteByteGo (overview; check the breaker segment before citing)
- Blogs and articles:
  - [CircuitBreaker](https://martinfowler.com/bliki/CircuitBreaker.html) — Martin Fowler
  - [Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) — Amazon Builders' Library
  - [Exponential Backoff And Jitter](https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/) — AWS Architecture Blog
  - [Fixing retries with token buckets and circuit breakers](https://brooker.co.za/blog/2022/02/28/retries.html) — Marc Brooker
  - Also: [Addressing Cascading Failures](https://sre.google/sre-book/addressing-cascading-failures/) (Google SRE), [Avoiding fallback in distributed systems](https://aws.amazon.com/builders-library/avoiding-fallback-in-distributed-systems/), [Using load shedding to avoid overload](https://aws.amazon.com/builders-library/using-load-shedding-to-avoid-overload/), [resilience4j CircuitBreaker docs](https://resilience4j.readme.io/docs/circuitbreaker), [EP9: Retry patterns](https://blog.bytebytego.com/p/retry-patterns-episode-9) (ByteByteGo)
- Papers:
  - Bronson et al., *Metastable Failures in Distributed Systems*, HotOS 2021: https://sigops.org/s/conferences/hotos/2021/papers/hotos21-s11-bronson.pdf
  - Huang et al., *Metastable Failures in the Wild*, OSDI 2022: https://www.usenix.org/conference/osdi22/presentation/huang-lexiang

---

## 5.3 Data Redundancy and Recovery

### Must-cover concepts
- **Define RPO and RTO with a timeline**. RPO (recovery point objective) is how much recent data you may lose, measured back from the failure. RTO (recovery time objective) is how long you may be down, measured forward. RPO drives the replication and backup **frequency**. RTO drives the **standby temperature** and restore throughput.
- **Redundancy is not backup**:
  - Replicas protect against hardware, host or AZ loss.
  - They faithfully copy `DROP TABLE`, bad migrations, application bugs and ransomware.
  - Backups and point-in-time recovery (PITR) protect against logical corruption.
  - Immutable or off-account copies protect against attackers.
  - The **3-2-1 rule**: 3 copies, 2 media, 1 off-site. Mention it as industry convention.
- **Replication modes recap** (they link to Stage 2):
  - Synchronous: RPO ≈ 0, but every commit pays the round-trip time (RTT).
  - Semi-sync or quorum: Postgres `synchronous_standby_names`, Aurora 4/6 writes.
  - Asynchronous: RPO equals the replication lag.
  - Note that an RDS Multi-AZ failover typically takes **60–120 s**. That is RTO, even with RPO ≈ 0.
- **Backups**: full, incremental and differential; logical (`pg_dump`) vs physical (snapshots).
  - **PITR = base backup + continuous WAL archive** (Postgres docs), replayed to a timestamp just before the bad statement.
  - Restore time is limited by **bandwidth**. GitLab's copy at ~60 Mbps took about 18 h.
- **Erasure coding** vs replication:
  - RS(k, m) splits data into k data shards and adds m parity shards. It survives any m losses with an overhead of (k+m)/k.
  - Examples: 8+4 = 1.5×; Backblaze 17+3 ≈ 1.18×, compared with 3.0× for triple replication.
  - **Trade-off missed by legacy**: repairing one lost shard means reading k shards, which costs network bandwidth and tail latency. This is why erasure coding is used for warm or cold data (Meta f4) and why Azure invented Local Reconstruction Codes (LRC).
- **Correlated failures**: disks from the same batch, a whole rack, an AZ power loss, a bad deploy everywhere. Redundancy only helps if failure domains are independent. Place replicas across AZs or regions.
- **DR strategies** (AWS whitepaper), from cheapest and slowest to most expensive and fastest:
  - Backup and restore: RPO/RTO of hours.
  - Pilot light: core data replicated, compute off. Tens of minutes.
  - Warm standby: scaled-down copy running. Minutes.
  - Multi-site active/active: near zero, but with conflict and consistency costs.
- **Test restores**:
  - "Schrödinger's backup".
  - GitLab 2017: 5 backup and replication mechanisms, none usable in time; `pg_dump` 9.2 silently failing against Postgres 9.6.
  - Hold game days and chaos engineering (Netflix Chaos Monkey) and measure the RTO you actually achieve.
- **Durability math**: the chance of losing data ≈ the chance that more than m failures land inside one repair window. Faster repair raises durability. S3 is designed for 11 nines and stores data across at least 3 AZs.

### First-principles angle
- **Root problem**: every storage device and site eventually fails, and people make mistakes. Data that exists in only one place, or only in one *timeline*, will be lost.
- **Ground truths**:
  - Light in fibre travels about 200 km per ms, so cross-region synchronous commits add tens of ms.
  - Restore time ≈ data size ÷ restore bandwidth: 1 TB at 1 Gbps ≈ 2.2 h, and at 60 Mbps ≈ 37 h.
  - Replication is not time travel.
  - Overhead: N-way replication costs N×, RS(k, m) costs (k+m)/k.
- **Evolution**:
  - **v0** a single disk. *Breaks*: one disk failure means total loss.
  - **v1** nightly `pg_dump` to S3. *Breaks*: RPO is 24 h, RTO is hours, and nobody verifies the dump (GitLab).
  - **v2** a streaming async replica plus daily snapshots. *Breaks*: a replica copies `DROP TABLE` instantly, and async lag means losing the last seconds on failover.
  - **v3** a sync or quorum replica in another AZ, WAL archiving for PITR, and automated restore tests. *Breaks*: a region outage; storage costs 3× on cold data.
  - **v4** cross-region replica and pilot light or warm standby, erasure coding for cold blobs, immutable cross-account backups, quarterly DR drills. *vN* is active/active only if the business RTO and RPO demand it.
- **Validate**:
  - Schedule restore jobs that restore into a scratch environment, run checksum and row-count checks, and record the actual RTO.
  - Run a monthly PITR to "5 minutes before X".
  - Alert on replication lag against the RPO budget.

### Real-world use cases
1. **GitLab.com, 31 Jan 2017**. An engineer ran `rm -rf` on the primary's data directory instead of the secondary's, removing about 300 GB before stopping it. `pg_dump` backups were empty because of a 9.2 vs 9.6 version mismatch. GitLab restored from an LVM snapshot about 6 h old: about 5,000 projects, 5,000 comments and 700 new users lost, about 18 h down. https://about.gitlab.com/blog/2017/02/10/postmortem-of-database-outage-of-january-31/
2. **GitHub, 21 Oct 2018**. A 43 s cross-coast partition. Orchestrator (built on Raft) failed over to US West, and writes landed on both sides. GitHub chose consistency over speed and spent 24 h 11 min restoring from backups and reconciling. No user data was lost, but a few seconds of writes needed manual reconciliation. https://github.blog/2018-10-30-oct21-post-incident-analysis/
3. **Meta f4 warm BLOB storage** (OSDI 2014). Reed-Solomon plus XOR across data centres cut the effective replication factor from 3.6× to 2.8× or 2.1× for more than 65 PB. https://www.usenix.org/conference/osdi14/technical-sessions/presentation/muralidhar
4. **Backblaze Vaults**. Every file is split into 17 data and 3 parity shards across 20 storage pods, and can be rebuilt from any 17. Backblaze open-sourced its Java Reed-Solomon library. https://www.backblaze.com/blog/reed-solomon/
5. Also usable: **Cloudflare, Nov 2020**. The primary failover worked without data loss, but a defect forced a rebuild of every replica, and the primary was then overloaded by reads: redundancy existed on paper but not in time. https://blog.cloudflare.com/a-byzantine-failure-in-the-real-world/ . **Netflix active-active**. https://netflixtechblog.com/active-active-for-multi-regional-resiliency-c47719f6685b

### Numbers to remember
- 3× replication = 200% overhead. RS 8+4 = 50%. Backblaze 17+3 ≈ 18% (Backblaze).
- Meta f4: 3.6× → **2.1×** effective replication (f4 paper).
- RDS Multi-AZ failover is typically **60–120 s** (AWS RDS docs).
- S3 is designed for **99.999999999%** durability across ≥ 3 AZs (S3 FAQ).
- GitLab: RPO actually achieved ≈ **6 h**, RTO ≈ **18 h**, limited by a disk throttle of about 60 Mbps (GitLab postmortem).
- Worked example: a 2 TB database restored at 200 MB/s takes about 2.8 h before WAL replay. If the RTO is 1 h, you need a warm standby, not restore-from-backup.

### Diagram ideas
- **timeline**: "RPO and RTO on an incident timeline". Last snapshot (T−24 h) → WAL archived continuously → last archived WAL segment (T−1 min) → **disaster at T** → detection → restore snapshot → replay WAL → service back (T+RTO). Bracket "data lost = RPO" and "downtime = RTO".
- **architecture**: "DR tiers side by side". Primary region (app + DB primary + sync replica in AZ-b) → async cross-region replica / S3 WAL archive → DR region drawn four ways: backup only, pilot light (DB only), warm standby (small app fleet), active/active. Annotate RPO/RTO and cost for each.

### Verified resources
- Videos:
  - [Dissecting GitHub Outage - Master failover failed](https://www.youtube.com/watch?v=ZirBDq1JwpY) — Arpit Bhayani (the oEmbed title uses legacy terminology; paraphrase it in prose)
  - [GitHub Outage - How databases are managed in production](https://www.youtube.com/watch?v=4mVJQJbw6Vw) — Arpit Bhayani
  - [RPO and RTO Explained](https://www.youtube.com/watch?v=rD3nBaS3OG4) — Amazon Web Services
  - [Distributed Systems 2.4: Fault tolerance](https://www.youtube.com/watch?v=43TDfUNsM3E) — Martin Kleppmann (kept from legacy, verified)
- Blogs and articles:
  - [Disaster recovery options in the cloud](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html) — AWS whitepaper
  - [Continuous Archiving and Point-in-Time Recovery](https://www.postgresql.org/docs/current/continuous-archiving.html) — PostgreSQL docs
  - [Decoding Durability - The D in ACID](https://arpitbhayani.me/blogs/durability) and [What happens when a primary or replica fails](https://arpitbhayani.me/blogs/handling-outages-master-replica) — arpitbhayani.me (the page title and slug use legacy terminology; paraphrase in prose)
  - [Postmortem of database outage of January 31](https://about.gitlab.com/blog/2017/02/10/postmortem-of-database-outage-of-january-31/) — GitLab
- Papers:
  - f4: Facebook's Warm BLOB Storage System (OSDI 2014): https://www.usenix.org/conference/osdi14/technical-sessions/presentation/muralidhar
  - Erasure Coding in Windows Azure Storage (USENIX ATC 2012, LRC): https://www.usenix.org/conference/atc12/technical-sessions/presentation/huang
  - Amazon Aurora (SIGMOD 2017, 6 copies across 3 AZs, quorum writes): https://www.amazon.science/publications/amazon-aurora-design-considerations-for-high-throughput-cloud-native-relational-databases

---

## 5.4 Leader Election for auto-recovery

### Must-cover concepts
- **Why have a leader at all**: one node that decides makes ordering, de-duplication and scheduling simple. Examples are the database primary, a Kafka partition leader, the Kubernetes controller-manager and a cron scheduler. The cost is that the leader is a SPOF, so it must be **replaced automatically**, and **two leaders at once (split-brain)** must be impossible, or at least harmless.
- **Failure detection is guesswork**: heartbeats and timeouts cannot tell a dead node from a slow node or a partitioned one. Arpit's heartbeats and phi-accrual posts cover this. This is the root of every split-brain.
- **Approaches**, in increasing rigour:
  - Database row or advisory lock with a lease: fine for cron-style jobs.
  - **Lease** in a strongly consistent store, the most common pattern at Amazon (AWS Builders' Library). Examples: a DynamoDB conditional write, a ZooKeeper ephemeral node, an etcd lease, a Kubernetes `Lease` object (defaults 15 s lease, 10 s renew deadline, 2 s retry).
  - A built-in **consensus protocol** (Raft or Paxos) when the leader also holds replicated state.
  - Textbook ring algorithms (Bully, LCR, HS) are good for intuition but are not used in production. Arpit has videos on LCR and HS.
- **Quorums**: N = 2f + 1 nodes tolerate f failures, with a majority of ⌊N/2⌋ + 1. Two majorities always overlap, which is why two leaders cannot both commit in the same term.
  - **Correction to legacy**: legacy says even-sized clusters "split into equal halves and lose availability". The precise point is that N = 4 needs 3 votes and tolerates **1** failure, the same as N = 3, so the 4th node adds cost and a larger quorum but no fault tolerance. A 2–2 split leaves **neither** side with a majority, which is safe (no split-brain) but unavailable. N = 2 tolerates **0** failures.
- **Raft election mechanics**:
  - Roles are follower, candidate and leader.
  - Randomised election timeouts, 150–300 ms in the paper; etcd defaults to 100 ms heartbeats and a 1000 ms election timeout, with the guidance that the election timeout should be ≥ 10× RTT.
  - Each node votes once per term, and only for a candidate whose log is at least as up to date as its own (the election restriction).
  - Rule of thumb: broadcastTime ≪ electionTimeout ≪ MTBF.
  - **Correction to legacy lab**: "elect exactly 1 new leader with term + 1" is too strict. Split votes can push the term up by more than 1. The invariant is **at most one leader per term**, with a new term greater than the old one.
- **Zombie leaders and fencing tokens**:
  - A leader with a lease can pause (GC pause, VM freeze, network delay), let its lease expire, wake up and keep writing.
  - Fix: the lock service hands out a monotonically increasing **fencing token** (epoch) with each grant, and the *storage* rejects writes carrying an older token (Kleppmann's distributed-locking post).
  - **Clarify vs legacy**: inside Raft, the *term* already plays this role for followers, so Raft nodes do not need separate "fencing tokens". Fencing is for **external** resources guarded by a lease or lock.
  - The old leader on the minority side cannot commit writes, but **it can serve stale reads** unless it uses ReadIndex, CheckQuorum or leader leases.
- **FLP, stated precisely**:
  - **Correction**: in a fully asynchronous system, no *deterministic* consensus protocol can *guarantee termination* if even one process may crash (Fischer, Lynch and Paterson 1985).
  - Safety is still achievable. Raft and Paxos stay safe always and are live only when timing is "good enough" (partial synchrony), with randomised timeouts to break ties.
- **Partial partitions** (Cloudflare 2020) can cause repeated elections without a stable leader. Raft extensions PreVote and CheckQuorum exist for this reason.
- **Don't build it yourself**: use etcd, ZooKeeper, Consul or the database's own HA (Patroni, Orchestrator, RDS). Keep the leader's responsibilities small, as AWS advises.

### First-principles angle
- **Root problem**: we want exactly one decider. In an asynchronous network you cannot know whether the current one is dead, so any automatic replacement risks two deciders. Safety therefore has to come from **overlapping majorities and monotonic epochs**, not from timeouts.
- **Ground truths**:
  - Timeouts can only suspect a failure.
  - GC or VM pauses of seconds happen in practice.
  - Clocks drift, so leases need bounded drift assumptions.
  - Any two majorities of N share at least one node.
  - Elections take about 1–2 election timeouts, so failover is **≥ 1 s** with etcd defaults and about 15 s with Kubernetes defaults.
- **Evolution**:
  - **v0** a hard-coded leader in config, replaced by hand. *Breaks*: the RTO is human paging time (30+ min).
  - **v1** a watchdog script: "if the primary does not answer ping for 10 s, promote the replica". *Breaks*: a partition or slow primary leads to **two primaries** (split-brain).
  - **v2** a lease in one database. *Breaks*: the lock database is a SPOF, and a paused leader writes after its lease expires.
  - **v3** a lease in a consensus-backed store (etcd or ZooKeeper, 3 or 5 nodes) plus **fencing tokens** checked by storage. *Breaks*: partial partitions or a misconfigured topology can still fail over to the wrong place (GitHub 2018).
  - **v4** Raft inside the data system itself (etcd, CockroachDB, Kafka KRaft), with PreVote and CheckQuorum, election timeouts tuned to RTT, and failover policies limited by region or topology.
- **Validate**:
  - Run Jepsen-style tests: kill the leader, partition 2|3, pause the leader with SIGSTOP for longer than the lease.
  - Assert at most one leader per term, no lost acknowledged writes, and stale-token writes rejected.
  - Measure failover time against the RTO.

### Real-world use cases
1. **GitHub, Oct 2018**. Orchestrator, built on Raft, did exactly what consensus said. The West Coast plus public-cloud nodes formed a quorum and failed over the MySQL primaries during a 43 s partition. The result was valid for consensus but unacceptable for the application: writes on both coasts and cross-country latency. Lesson: the quorum topology and failover policy must reflect application constraints. https://github.blog/2018-10-30-oct21-post-incident-analysis/
2. **Cloudflare, 2 Nov 2020, "A Byzantine failure in the real world"**. A partially failing switch gave etcd nodes conflicting views. Node 1 kept starting elections while node 2 voted for node 3, so there was no stable leader. Their database HA manager, which relied on etcd, failed over a Postgres primary. The API and dashboard were degraded for 6 h 33 min. https://blog.cloudflare.com/a-byzantine-failure-in-the-real-world/
3. **Amazon leases**: "Leases are the most widely used leader election mechanism at Amazon". The article covers keeping leader work idempotent, checking the lease before acting, and the dangers of clock-based assumptions. https://aws.amazon.com/builders-library/leader-election-in-distributed-systems/
4. **Kubernetes control plane**. kube-controller-manager and kube-scheduler run in HA with `Lease` objects in etcd (defaults: lease 15 s, renew 10 s, retry 2 s). Only the holder acts. https://kubernetes.io/docs/concepts/architecture/leases/
5. **Google Chubby** (OSDI 2006). A 5-replica Paxos-based lock service used by GFS and Bigtable for leader election. It introduced "sequencers", which are fencing tokens. https://research.google/pubs/the-chubby-lock-service-for-loosely-coupled-distributed-systems/

### Numbers to remember
- Majority = ⌊N/2⌋ + 1. Failures tolerated: N=3 → 1, N=4 → 1, N=5 → 2, N=7 → 3.
- Raft paper election timeout **150–300 ms**. etcd defaults **100 ms** heartbeat and **1000 ms** election, with election ≥ **10× RTT** (etcd tuning docs).
- Kubernetes leader-elect defaults: **15 s / 10 s / 2 s** (lease / renew deadline / retry; kube-controller-manager reference).
- GitHub 2018: a **43 s** partition caused **24 h 11 min** of degradation.
- Cloudflare 2020: **6 h 33 min** of API impact from a partial switch failure.

### Diagram ideas
- **sequence**: "Raft election after leader loss, then a 2|3 partition". Participants A (old leader), B, C, D, E. A's heartbeats stop; C's timeout fires first; C sends RequestVote for term 6; D and E grant (3/5 majority); C sends AppendEntries heartbeats; A, isolated with B, keeps trying to replicate but gets only 2/5 acks so nothing commits; the partition heals; A sees term 6 > 5 and steps down.
- **sequence**: "Zombie leader vs fencing token" (Kleppmann). Client 1 acquires the lease (token 33) → GC pause → lease expires → Client 2 acquires it (token 34) and writes → Client 1 wakes and writes with 33 → Storage rejects it because 33 < 34.

### Verified resources
- Videos:
  - [Designing for Understandability: The Raft Consensus Algorithm](https://www.youtube.com/watch?v=vYp4LYbnnW8) — Diego Ongaro (Raft co-author)
  - [Distributed Systems 6.2: Raft](https://www.youtube.com/watch?v=uXEYuDwm7e4) and [Distributed Systems 6.1: Consensus](https://www.youtube.com/watch?v=rN6ma561tak) — Martin Kleppmann
  - [Unsolvable Distributed Consensus and The Two Generals' Problem](https://www.youtube.com/watch?v=DnOlqghKJMY) — Arpit Bhayani
  - [LCR algorithm for Leader Election in Distributed Systems](https://www.youtube.com/watch?v=NDBJr37dBzc) — Arpit Bhayani (textbook algorithm, for intuition)
- Blogs and articles:
  - [How to do distributed locking](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html) — Martin Kleppmann (fencing tokens)
  - [Leader election in distributed systems](https://aws.amazon.com/builders-library/leader-election-in-distributed-systems/) — Amazon Builders' Library
  - [Why Distributed Systems Need Consensus Algorithms Like Raft](https://arpitbhayani.me/blogs/why-consensus), [Heartbeats in distributed systems](https://arpitbhayani.me/blogs/heartbeats-in-distributed-systems), [Phi Accrual Failure Detection Algorithm](https://arpitbhayani.me/blogs/phi-accrual) — arpitbhayani.me
  - [The Raft Consensus Algorithm](https://raft.github.io/) — raft.github.io (interactive visualisation)
  - Also: [etcd tuning](https://etcd.io/docs/v3.5/tuning/), [Kubernetes Leases](https://kubernetes.io/docs/concepts/architecture/leases/)
- Papers:
  - Ongaro and Ousterhout, *In Search of an Understandable Consensus Algorithm* (Raft, USENIX ATC 2014): https://raft.github.io/raft.pdf
  - Fischer, Lynch and Paterson, *Impossibility of Distributed Consensus with One Faulty Process* (JACM 1985): https://groups.csail.mit.edu/tds/papers/Lynch/jacm85.pdf
  - Burrows, *The Chubby lock service* (OSDI 2006): https://research.google/pubs/the-chubby-lock-service-for-loosely-coupled-distributed-systems/ ; also Hunt et al., *ZooKeeper* (USENIX ATC 2010): https://www.usenix.org/legacy/event/atc10/tech/full_papers/Hunt.pdf

---

## Legacy errors and corrections (summary)
1. **5.1**: "L4 routes packets at kernel/XDP speed". XDP is one implementation choice (Katran, Unimog). L4 proxies such as HAProxy in TCP mode run in user space. Legacy also omits P2C, the distributed least-connections partial-view problem, and fleet-wide ejection by deep health checks.
2. **5.2**: the full-jitter formula `random(0, 2^i × base)` lacks the **cap**: `random(0, min(cap, base·2^i))`.
3. **5.2**: "blind retries multiply traffic 3–10×" understates layered retries. 3 tries per layer across 5 layers = **243×** (AWS).
4. **5.2**: fallback is presented as always good. AWS recommends avoiding rarely exercised fallbacks. Hystrix (implicitly the model) is in maintenance mode.
5. **5.3**: "Erasure coding 8+4 = 50% overhead vs 3× = 200%" is **correct**, but legacy omits the repair-bandwidth cost, which is why erasure coding suits warm or cold data. "Cross-AZ sync replicas → RPO = 0" holds only if failover promotes the synchronous replica, and RTO is still about 60–120 s on RDS.
6. **5.4**: "even-sized clusters split into equal halves and lose availability" is misleading (see the 5.4 correction). 4 nodes tolerate 1 failure like 3 nodes; a 2–2 split is unavailable but safe.
7. **5.4**: the lab check "new leader with `term + 1`" is wrong. Split votes can raise the term more than once. The invariant is at most one leader per term.
8. **5.4 and stage diagram**: "Higher term and fencing token grant authoritative writes" mixes up two mechanisms. Raft's term acts as the epoch, while fencing tokens protect external storage from lease holders. The isolated old leader cannot commit, but it can serve stale reads unless it uses ReadIndex, CheckQuorum or leases.
9. **5.4**: the FLP wording should say *deterministic* protocols cannot *guarantee termination*. Safety is unaffected, and Raft relies on partial synchrony and randomisation.
10. **Resources**: every legacy "read" link is the generic System Design Primer, and the videos come from small channels. Replace them with the verified lists above.

---

## Stage 5 reading list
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
