# Stage 9 research brief: Critical Systems

Stage question (legacy): how do we build split-storage versioning systems, real-time fraud scorers and multi-stage recommendation funnels, and how do we combine streaming features, ML inference and strict latency SLAs?

Topics: 9.1 Designing GitHub Gists · 9.2 Designing Fraud Detection · 9.3 Designing Recommendation Engine.

Cross-cutting thread for the writer: all three are **"cheap path first, expensive path only where it pays"** designs.
- Gists keep metadata in a database, put immutable content in a content-addressed object store, and replicate it.
- Fraud runs cheap rules and precomputed features inline and does heavy computation asynchronously.
- Recommendations use a funnel of cheap retrieval followed by expensive ranking on a few hundred items.

Each topic should name the latency or storage budget that forces its shape.

---

## 9.1 Designing GitHub Gists

### Must-cover concepts
- **What a gist is.** It is a small Git repository: one or more files, full revision history, cloneable over `git_pull_url`, and forkable. On GitHub, gists live on the same Git file-server tier (Spokes) as repositories. The Spokes post says it stores "over 38 million Git repositories and over 36 million gists", with at least 3 copies of each.
- **Split storage.**
  - Metadata goes in a relational database: owner, description, public/secret flag, timestamps, star and fork counts, and a pointer to the repository.
  - Content goes in Git objects on file servers.
  - Teach *why*: large text blobs in SQL rows pollute the buffer pool, slow down backups and replication, and cannot be deduplicated.
- **Git object model.**
  - A blob is a file's content, a tree is a directory listing, and a commit is a snapshot plus its parent(s).
  - An object ID is the hash of the content, so identical content is stored once. This is *content addressing*.
  - Commits are **snapshots, not diffs**. Deltas exist only as a compression detail inside packfiles.
- **Forks without copying.** A GitHub fork is a shallow repository with no objects of its own. It borrows objects through Git **alternates** from a shared `network.git` per fork network. Garbage collection must then reason about reachability across the whole network (GitHub's "Scaling Git's garbage collection" post).
- **Public vs secret gists.**
  - Secret gists are unlisted and unsearchable, but **not private**: anyone with the URL can read them (GitHub docs).
  - Their security rests on the ID being unguessable.
  - Today GitHub gist IDs are 32 hex characters (128 bits) for *public* gists too. Example: the API's `/gists/public` returns IDs like `479de551a8990795452dd6888b677e32`. Only very old gists have small numeric IDs (`gist.github.com/schacon/1`).
- **Serving user content safely.**
  - Raw files are served from a separate cookie-less domain (`gist.githubusercontent.com`) with `nosniff` and `text/plain` types.
  - The pattern comes from GitHub moving Pages to `github.io` in 2013 (related-domain cookie and CSRF risks) and from Google's "Content hosting for the modern web".
- **Render pipeline.** Syntax highlighting and Markdown rendering are CPU-heavy. They are cacheable per blob SHA, because the content never changes for a given SHA. This is a great example of "immutable means trivially cacheable".
- **API limits that reveal the architecture.**
  - The REST API returns up to 1 MB per file, with `truncated: true` beyond that.
  - Files larger than 10 MB must be cloned.
  - The files list truncates at 300 files.
  - The lesson: the API is a metadata and preview layer, and Git is the source of truth.
- **Secret scanning.** GitHub scans secret gists for partner token formats and notifies the issuing provider (secret scanning partner program). For repositories, push protection blocks pushes *synchronously*. Explain the sync vs async trade-off.
- **Replication and consistency.**
  - Spokes favours consistency plus partition tolerance (the C and P of the CAP theorem, which says a system cut off by a network partition must choose between consistency and availability).
  - Spokes "will refuse to accept writes that it cannot commit, synchronously, to at least two replicas" out of 3. This is a good concrete quorum example.
  - Read-your-writes (you always see your own latest save): route the author's post-save read to an up-to-date replica.

### Legacy errors and corrections
- "Content-addressed storage (SHA-256)": **Git and GitHub use SHA-1 object IDs**, hardened with collision detection since 2017 (GitHub blog). A SHA-256 object format exists in Git (`hash-function-transition` doc), but it is not what GitHub gists use. Deduplication works with either hash; say "a cryptographic hash (SHA-1 in Git today)".
- "Store file blobs/diffs content-addressed in S3 or bare Git repos": GitHub stores gists as **real Git repos on replicated file servers (Spokes)**, not S3. Git stores **snapshots**, not diffs; deltas only appear in packfiles. S3 plus a hash-keyed blob store is a valid *alternative* design, but present it as such.
- "Public gists use short Base62 IDs; secret gists use 128-bit tokens": not GitHub's practice. All modern gist IDs are 128-bit hex. A short ID for public content is a defensible design choice, but label it a design option.
- "Async Kafka scans commits for leaked API keys": invented implementation detail. GitHub documents the *what* (partner pattern scanning, push protection), not Kafka. Present any async pipeline as a generic design.
- "Reference-count forks": GitHub does not refcount. It uses shared object pools (alternates/`network.git`) plus reachability-based GC. Refcounting is a reasonable model for an S3-backed design, so label it as such.
- Legacy videos are generic interview listicles ("Top 10 System Design Interview Questions", "65 System Design Questions"); replace them.

### First-principles angle
- **Root problem:** store many small, versioned, mostly-immutable text bundles cheaply. Make forks and revisions nearly free, make reads fast and safe to render, and keep "secret" links unguessable.
- **Ground truths:**
  - Content is immutable once committed. Same bytes give the same hash, so deduplication and permanent caching come free.
  - Most gists are tiny (KB), but a few are huge. The API caps of 1 MB per file and 300 files prove the tail exists.
  - Guessing a 128-bit ID: at 10^9 guesses/s against 10^9 gists, the expected time to hit *any* gist is about 2^128 / 10^18 ≈ 3.4×10^20 s, around 10^13 years. A 6-character Base62 ID (about 5.7×10^10 values) falls in under a minute at the same rate.
  - Disks fail. GitHub keeps 3 replicas and requires 2 synchronous acknowledgements per write.
  - Serving user-supplied HTML/JS from your main origin lets it read your cookies, which means XSS (cross-site scripting).
- **v0 → vN:**
  - **v0: one table** `pastes(id, body TEXT)`. Breaks with no history, no multi-file support, rows of several MB bloating the database, and sequential IDs that are enumerable.
  - **v1: metadata DB + blob store keyed by SHA, revisions as a list of (filename → blob SHA).** Gets deduplication and immutable caching. Breaks because forks still copy the revision lists, and there is no branching or merging.
  - **v2: each gist is a Git repo** (blobs/trees/commits) on file servers, and forks use alternates on a shared object pool. Gets free history, diffs computed on demand, and clone/push. Breaks because a single file server is a single point of failure.
  - **v3: replicated repos** (3 copies, 2-of-3 synchronous writes, router picks a healthy replica). The metadata DB is sharded. Breaks on render CPU and hot gists.
  - **vN:**
    - Render cache keyed by blob SHA and a CDN for raw content on a sandbox domain.
    - Random 128-bit IDs.
    - Secret scanning: synchronous for push protection, asynchronous for notifying partners.
    - Rate limiting on create.
- **Validate:**
  - Deduplication ratio, measured as bytes stored over bytes written.
  - p99 latency of save-then-view (read-your-writes).
  - Replica divergence repair time.
  - An enumeration test: attempts per second against a non-existent-ID 404 rate limit.
  - Confirm that raw content cannot set cookies on the main domain.

### Real-world use cases
- **GitHub Spokes (formerly DGit):** application-level Git replication, 3 replicas, synchronous to 2. It hosts gists and repos alike. Sources: https://github.blog/2016-09-07-building-resilience-in-spokes/ and https://github.blog/2016-04-05-introducing-dgit/
- **GitHub fork networks via alternates:** almost 11,000 forks of Rails share one `network.git` instead of 11,000 copies. Source: https://github.blog/2015-09-22-counting-objects/
- **GitHub moving user content to github.io:** related-domain cookie, session fixation and CSRF risks forced a separate domain. Source: https://github.blog/2013-04-05-new-github-pages-domain-github-io/
- **Google's sandbox domains** for user content (googleusercontent.com): https://security.googleblog.com/2012/08/content-hosting-for-modern-web.html

### Numbers to remember
- 36M+ gists and 38M+ repos on Spokes in 2016, with ≥3 copies each and writes committed to ≥2 synchronously (Spokes post).
- API limits: 1 MB per file before truncation, 10 MB or more requires cloning, 300 files per gist listing (GitHub REST docs).
- Git object ID: SHA-1, 160 bits (40 hex characters). Gist ID: 128 bits (32 hex characters).
- 11,000 Rails forks share one object store (Counting Objects).
- GitHub's stored repository data was quoted as 18.6 PB, an overcount of about 5× because of replicas (GC post).
- Secret leakage: over 100,000 public repositories leaked secrets, with thousands of new unique secrets per day (NDSS 2019, "How Bad Can It Git?").

### Diagram ideas
1. **architecture: "Gist write and read paths".**
   - Nodes: Browser/CLI → API (Rails) → Metadata DB (gist row, owner, visibility); API → Git router → Spokes replicas ×3 (2-of-3 synchronous acknowledgement); secret-scanner queue → partner notification.
   - Read path: Browser → render cache (keyed by blob SHA) → raw CDN on `gist.githubusercontent.com` (sandbox domain).
2. **tree: "Content addressing and forks".**
   - Commit → tree → blobs, with two revisions sharing an unchanged blob.
   - A fork repo with an "alternates" edge pointing to `network.git`.

### Verified resources
- Videos:
  - [Building Reliability with Spokes, GitHub Universe 2016](https://www.youtube.com/watch?v=DY0yNRNkYb0): GitHub · the replication tier that stores gists.
  - [How GitHub Sharded Their Databases Without Downtime and Broke Their Monolith](https://www.youtube.com/watch?v=Tq1fif3rcnQ): Arpit Bhayani · the metadata side of GitHub.
  - [Git Internals by John Britton of GitHub, CS50 Tech Talk](https://www.youtube.com/watch?v=lG90LZotrpo): CS50 · blobs, trees, commits, SHA addressing.
  - [How Git Works: Explained in 4 Minutes](https://www.youtube.com/watch?v=e9lnsKot_SQ): ByteByteGo · quick refresher.
- Blogs and docs:
  - [Commits are snapshots, not diffs](https://github.blog/2020-12-17-commits-are-snapshots-not-diffs/): GitHub Blog.
  - [Git Internals: Git Objects](https://git-scm.com/book/en/v2/Git-Internals-Git-Objects) and [Packfiles](https://git-scm.com/book/en/v2/Git-Internals-Packfiles): Pro Git.
  - [Creating gists](https://docs.github.com/en/get-started/writing-on-github/editing-and-sharing-content-with-gists/creating-gists) ("secret gists aren't private") and [REST API endpoints for gists](https://docs.github.com/en/rest/gists/gists) (truncation limits): GitHub Docs.
  - [Secret scanning partner program](https://docs.github.com/en/code-security/secret-scanning/secret-scanning-partnership-program/secret-scanning-partner-program) and [Push protection](https://docs.github.com/en/code-security/secret-scanning/introduction/about-push-protection): GitHub Docs.
  - [SHA-1 collision detection on GitHub.com](https://github.blog/security/application-security/sha-1-collision-detection-on-github-com/) and [Git hash-function transition](https://git-scm.com/docs/hash-function-transition): use these to correct the SHA-256 claim.
  - [Scaling Git's garbage collection](https://github.blog/2022-09-13-scaling-gits-garbage-collection/): GitHub Blog · GC across fork networks.
  - [System Design Primer: Pastebin](https://github.com/donnemartin/system-design-primer/blob/master/solutions/system_design/pastebin/README.md): the v0/v1 baseline.
- Papers:
  - [Venti: a new approach to archival storage (FAST 2002)](https://www.usenix.org/legacy/events/fast02/quinlan/quinlan.pdf): the classic content-addressed storage paper.
  - [How Bad Can It Git? Characterizing Secret Leakage in Public GitHub Repositories (NDSS 2019)](https://www.ndss-symposium.org/ndss-paper/how-bad-can-it-git-characterizing-secret-leakage-in-public-github-repositories/): why secret scanning exists.
  - [Finding a needle in Haystack: Facebook's photo storage (OSDI 2010)](https://www.usenix.org/legacy/event/osdi10/tech/full_papers/Beaver.pdf): the alternative of a metadata/blob split at scale.

---

## 9.2 Designing Fraud Detection

### Must-cover concepts
- **Decision, not prediction.** The output is ALLOW / STEP_UP (3-D Secure, OTP, ID check) / BLOCK / REVIEW. A model outputs P(fraud); a **policy** (threshold or rules) turns it into an action.
  - Stripe's guide: "block if P(fraud) > 0.7".
  - Teach that the threshold is a business choice trading lost fraud against lost good customers.
- **Class imbalance and metrics.**
  - Stripe: fraud is "on the order of 1 out of every 1,000 payments". A model that says "never fraud" is 99.9% accurate and useless.
  - Use precision (of the payments we block, how many were fraud), recall (of all fraud, how much we caught), the PR curve, and cost-weighted metrics. Do not use accuracy.
  - The Kaggle/ULB dataset shows 492 fraud cases in 284,807 transactions (0.172%).
- **Rules plus ML, both.**
  - Rules are instant, explainable, auditable and good against known attacks (card testing, velocity).
  - ML generalizes to new combinations of features.
  - Stripe Radar exposes both. Uber RADAR mines *rules* from anomalies and has humans approve them. Meta's Sigma is a rule and policy engine at more than 1M requests/s.
- **Features are the product.**
  - Velocity counts: transactions per card, IP or device over 5 min / 1 h / 24 h.
  - Distinct cards per device, geo-velocity (impossible travel), account age, and BIN/issuer country mismatch.
  - Network-wide signals: Stripe sees a card across many merchants. This is its stated "biggest strength".
- **Online/offline feature parity.**
  - Training-serving skew happens when a feature is computed differently in the batch training pipeline and the live serving path.
  - Point-in-time-correct joins in training avoid label leakage (using information that was not available at decision time).
  - A feature store (Feast, Michelangelo's) defines a feature once and materializes it to both paths.
- **Streaming aggregation.**
  - Sliding or tumbling windows in Flink or Kafka Streams keep counts fresh. A sliding window counts over a moving span; a tumbling window resets at fixed boundaries.
  - Event-time vs processing-time and late events matter.
  - Redis counters are the v1 version.
- **Label delay and drift.**
  - Chargebacks arrive weeks to months later. Recent data is "immature" (Uber RADAR projects losses to maturity).
  - Adversaries adapt, which is concept drift (the relationship between features and fraud changes). This forces frequent retraining, shadow deployment (a new model scores live traffic without acting) and holdouts.
- **Feedback-loop bias.** If you block a payment, you never learn whether it was fraud. Keep a small random holdout or use counterfactual evaluation; Stripe's guide covers this under evaluating policies.
- **Fail-open vs fail-closed** when the scorer times out: fall back to rules only and decide per merchant risk appetite. Idempotent decisions mean a retry yields the same verdict (link to Arpit's idempotency video).

### Legacy errors and corrections
- "Feedback labels (chargebacks) arrive 30–90 days late": too short. Stripe docs say customers file disputes "usually within 120 days of payment" (longer for future-dated services, and some providers allow 180). The issuer decision takes another 2–3 months. Labels can take **4–6+ months to fully mature**.
- Imbalance numbers are inconsistent: the problem statement says "<0.1% fraud" but labChecks says "1% fraud". Use about 0.1% (Stripe: about 1 in 1,000) and note that it varies by vertical.
- "Rules stop known attacks instantly in 0.1 ms": plausible for in-memory rules, but unsourced. Phrase it as "sub-millisecond in memory".
- The watch link is a **content-moderation** ML design video (Hello Interview "Harmful Content Detection"), not fraud. Replace it with fraud-specific talks.
- The legacy read list leans on a Medium tutorial; prefer Stripe, Uber, Airbnb or Meta primary sources.

### First-principles angle
- **Root problem:** decide, inside a checkout's latency budget, whether to let money move. You do this with incomplete, adversarial, heavily imbalanced, late-labelled data. Both error types cost money: fraud loss plus chargeback fees on one side, lost sales and churned customers on the other.
- **Ground truths:**
  - Radar decides in under 100 ms using more than 1,000 characteristics, and wrongly blocks only 0.1% of legitimate payments (Stripe).
  - Fraud base rate is about 0.1%, so a 1% false-positive rate means blocking about 10 good customers per fraudster.
  - Labels mature over 120+ days.
  - Joining raw history inline (for example, scanning 24 h of a card's transactions) is too slow at thousands of TPS (transactions per second), so aggregates must be precomputed.
  - Fraudsters probe: card testing sends many small authorizations quickly, so velocity features must be fresh within seconds.
- **v0 → vN:**
  - **v0: no checks**, relying on the processor's CVV/AVS checks (card security code and address verification). Breaks at the first card-testing wave.
  - **v1: static rules in the app**, such as "more than 5 failed attempts per card per hour → block" with Redis counters. Breaks because attackers learn the thresholds, the rule count explodes, and false positives rise.
  - **v2: offline-trained model scored inline** with features computed by batch SQL. Breaks on stale features (hours old), training-serving skew, and an inline database join that blows the latency budget.
  - **v3: streaming features** (Kafka → Flink windows → online KV store), a feature store shared between training and serving, and a model server inside the latency budget, with the rules engine kept in front. Breaks on drift and delayed labels.
  - **vN:**
    - Shadow and canary model rollout plus a random holdout for unbiased labels.
    - Frequent retraining.
    - Case-management UI for analysts, with automated rule mining (Uber RADAR).
    - Graph and network features.
    - Step-up authentication as a middle action.
    - Fail-open to rules on timeout.
- **Validate:**
  - Recall at a fixed false-positive rate.
  - Dispute rate under card-network thresholds.
  - p99 scoring latency well under 100 ms.
  - Feature freshness lag.
  - Online/offline feature-value diff monitoring.
  - Replay a synthetic card-testing burst and confirm the decision flips within N events.

### Real-world use cases
- **Stripe Radar:**
  - More than 1,000 characteristics, under 100 ms, 0.1% false-block rate.
  - Moved in mid-2022 from a Wide & Deep XGBoost+DNN ensemble to a pure DNN for faster training. Dropping XGBoost naively would have cost 1.5% recall.
  - Source: https://stripe.com/blog/how-we-built-it-stripe-radar. Primer: https://stripe.com/guides/primer-on-machine-learning-for-fraud-protection
- **Uber Project RADAR:**
  - Hourly time-series anomaly detection on payment losses, plus FP-Growth rule mining.
  - Humans approve rules before they go into the Mastermind rule engine.
  - Handles immature (delayed) loss data explicitly.
  - Source: https://www.uber.com/blog/project-radar-intelligent-early-fraud-detection/
- **Airbnb:**
  - Real-time risk ML, and "targeted friction" (step-up checks instead of a binary block).
  - Sources: https://medium.com/airbnb-engineering/architecting-a-machine-learning-system-for-risk-941abbba5a60 and https://medium.com/airbnb-engineering/fighting-financial-fraud-with-targeted-friction-82d950d8900e
- **Meta Sigma:**
  - Rule and policy engine for spam and abuse, rewritten in Haskell, serving more than 1M requests/s.
  - Haxl batches data fetches automatically.
  - Source: https://engineering.fb.com/2015/06/26/security/fighting-spam-with-haskell/

### Numbers to remember
- Under 100 ms per decision, more than 1,000 features, 0.1% of good payments wrongly blocked (Stripe Radar blog).
- Fraud rate of about 1 in 1,000 payments (Stripe). Public benchmark: 0.172% (ULB credit card dataset, via the fraud-detection handbook).
- Dispute filing window usually 120 days, plus 2–3 months for the issuer decision (Stripe docs).
- Sigma: more than 1M requests/s (Meta).
- Recall lost by naively dropping XGBoost: 1.5% (Stripe), showing that small recall points matter.

### Diagram ideas
1. **architecture: "Sync scoring path and async feature path".**
   - Sync path: Checkout → Payment API → Fraud service, which calls the Rules engine, the Online feature store (Redis/KV) and the Model server, then the Policy (ALLOW/STEP_UP/BLOCK/REVIEW) → Payment processor.
   - Async path: Payment events → Kafka → Flink (5 min/1 h/24 h windows) → Online store, with Kafka also feeding the offline lake → Training (point-in-time joins) → Model registry → Model server.
   - Feedback: Chargebacks/disputes (120 days later) → Labels → lake.
2. **timeline: "Life of a label".**
   - t=0 decision → t+minutes analyst review → t+days customer notices → t+≤120 days dispute filed → t+2–3 months dispute resolved → label used in retraining.
   - Shows why recent data is immature and the model is always learning from the past.

### Verified resources
- Videos:
  - [Detecting and Mitigating Fraud in Realtime at Airbnb, Eric Levine (CodeConf 2015)](https://www.youtube.com/watch?v=gSbLvgof-f8): GitHub/CodeConf · real-time rules plus ML.
  - [Stripe Machine Learning with Michael Manapat](https://www.youtube.com/watch?v=1XV3849vx44): Software Engineering Daily · Radar's ML lead on features and evaluation.
  - [Michelangelo: Machine Learning @Uber](https://www.youtube.com/watch?v=iCpp5mqTeXE): InfoQ · feature store and online serving.
  - [Martin Kleppmann: Event Sourcing and Stream Processing at Scale](https://www.youtube.com/watch?v=avi-TZI9t2I): DDD Europe · the streaming backbone.
  - [Designing Idempotent API Endpoints for Payments at Stripe](https://www.youtube.com/watch?v=J2IcD9FZvZU): Arpit Bhayani · retries that do not re-decide or double-charge.
- Blogs and docs:
  - [How Stripe Detects Fraudulent Transactions Within 100 ms](https://blog.bytebytego.com/p/how-stripe-detects-fraudulent-transactions): ByteByteGo.
  - [Meet Michelangelo: Uber's Machine Learning Platform](https://www.uber.com/blog/michelangelo-machine-learning-platform/): Uber · the origin of the feature-store idea.
  - [Isolation Forest: Fast and Efficient Anomaly Detection](https://arpitbhayani.me/blogs/isolation-forest/) and [Sliding Window Rate Limiting](https://arpitbhayani.me/blogs/sliding-window-ratelimiter/): Arpit Bhayani · anomaly scoring and velocity counters from first principles.
  - [How disputes work](https://docs.stripe.com/disputes/how-disputes-work): Stripe Docs · label-delay numbers.
  - [Windows | Apache Flink](https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/windows/) and [Feast docs](https://docs.feast.dev/): official docs.
  - [Reproducible Machine Learning for Credit Card Fraud Detection: Practical Handbook](https://fraud-detection-handbook.github.io/fraud-detection-handbook/): ULB · free book on imbalance, delayed labels and evaluation.
  - [How Real-Time Streaming Prevents Fraud](https://www.confluent.io/blog/real-time-streaming-prevents-fraud/): Confluent (kept from legacy, verified).
- Papers:
  - [Hidden Technical Debt in Machine Learning Systems (NeurIPS 2015)](https://papers.nips.cc/paper/5656-hidden-technical-debt-in-machine-learning-systems): feedback loops, training-serving skew, glue code.
  - [Rules of Machine Learning](https://developers.google.com/machine-learning/guides/rules-of-ml): Google · "start with heuristics", and the training-serving skew rules (#29–#37).

---

## 9.3 Designing Recommendation Engine

### Must-cover concepts
- **Funnel architecture: retrieval → (light ranking) → heavy ranking → re-ranking/filters.**
  - YouTube (2016 paper): candidate generation takes "millions → hundreds", then ranking produces "dozens".
  - Instagram Explore: billions of items → thousands of candidates → a lightweight two-tower first stage → a heavy MTML (multi-task multi-label) model on the **top 100** → final rerank with business and integrity rules.
  - Twitter Home Mixer: candidate sources → feature hydration of **~6,000 features** → ML scoring → filters (author diversity, in/out-of-network balance, seen-dedup, visibility).
- **Candidate sources.**
  - Collaborative filtering:
    - item-item, as in Amazon 2003, whose offline similar-items table makes online cost independent of the number of customers;
    - matrix factorization;
    - graph random walks, as in Pinterest Pixie.
  - Content-based retrieval.
  - Two-tower embeddings plus ANN (approximate nearest neighbour) search with HNSW or Annoy.
  - Trending and popularity.
  - Social graph (in-network).
- **Two-tower vs ranking model.**
  - Two-tower: user and item embeddings are computed independently, so item vectors can be precomputed and indexed. It is cheap, but it cannot model rich user×item cross features.
  - The heavy ranker sees cross features and predicts several engagement probabilities.
- **Value model (multi-objective).** Instagram: `EV = W_click·P(click) + W_like·P(like) − W_see_less·P(see less) + …`. Weights are tuned by business goals and A/B tests.
- **Objective choice matters.**
  - YouTube ranks by expected **watch time** (weighted logistic regression), not CTR (click-through rate), to avoid clickbait.
  - ByteByteGo's clickbait case studies cover Meta, LinkedIn and YouTube.
- **Offline/nearline/online split** (Netflix tech blog; Eugene Yan's 2×2):
  - offline: training, embeddings, ANN index build;
  - nearline: update user state after events;
  - online: retrieval, ranking, filtering within about 100–200 ms.
- **Cold start.**
  - New users: popularity by region, onboarding picks, context such as device and time.
  - New items: content features, exploration slots (bandits, a method that reserves some traffic to try uncertain items).
- **Freshness and feedback loops.**
  - Instagram fine-tunes models hourly. Pixie runs real time on an in-memory graph.
  - Popularity bias and filter bubbles call for diversity constraints and exploration.
- **Seen-filter.** A per-user Bloom filter or set of seen IDs. A Bloom filter never gives false negatives, so seen items are never re-shown. Its false positives suppress a few unseen items, which is acceptable here. This links to Arpit's Bloom filter lecture.
- **Evaluation.**
  - Offline metrics: recall@K, NDCG (normalized discounted cumulative gain).
  - Online A/B on long-term metrics (retention, watch time, satisfaction surveys), not just CTR.

### Legacy errors and corrections
- The Jay Feng video is labelled "Google ML System Design: YouTube Recommendations", but its real title is "Google Machine Learning System Design Mock Interview". Relabel or replace it.
- "Scoring latency scales linearly with candidate count N": true for compute, but batched GPU/CPU inference amortizes it, and feature fetch is often the real bottleneck. Twitter hydrates about 6,000 features per candidate. Add that nuance.
- "ANN retrieves top-500 from millions in <10 ms": order of magnitude is right, but add that ANN is *approximate* (recall < 100%, tunable via HNSW `ef`/`M`) and memory-bound (the index must fit in RAM).
- "Funnel 10^7 → 500 → 50 → 10" is fine as an illustration. Cite real numbers next to it: YouTube millions → hundreds → dozens, Instagram thousands → 100.
- Deleting the funnel for fewer than 10,000 items is right in spirit. With small catalogs, item-item co-occurrence plus popularity (Amazon 2003) is the honest v0.

### First-principles angle
- **Root problem:** for each request, choose the ~10–50 items (out of millions to billions) that maximize a long-term user-value objective. Do it in about 100–200 ms, for new users and items too, without trapping users in feedback loops.
- **Ground truths:**
  - Compute per request is bounded. Scoring 10^7 items × even 10 µs each is 100 s, so you must prune.
  - The catalog is 3 billion nodes and 17–18 billion edges at Pinterest.
  - A Pixie server handles 1,200 requests/s at 60 ms. Pixie-backed systems drive more than 80% of Pinterest engagement.
  - Engagement is sparse and noisy: most users interact with a tiny fraction of items.
  - Recommendations drive most consumption: Netflix reports about 80% of hours streamed come from recommendations (Gomez-Uribe & Hunt 2015).
- **v0 → vN:**
  - **v0: global popularity list**, cached. Breaks because it is not personal and the rich get richer.
  - **v1: item-item co-occurrence** ("people who bought X also bought Y"), precomputed offline into a KV table. Online is a lookup. Breaks with no signal for new users or items and stale daily batches.
  - **v2: embeddings plus ANN retrieval** (two-tower), multiple candidate sources merged. Breaks because retrieval-score ordering is a poor final ranking and cannot use cross features.
  - **v3: heavy multi-task ranker on the top ~100–1,000** with fresh features from an online store, plus a value-model formula. Breaks on clickbait (CTR-optimized), repetition and filter bubbles.
  - **vN:**
    - Re-ranking for diversity, seen-filter, integrity and business rules.
    - Exploration for cold start.
    - Nearline user-state updates and hourly retraining.
    - A/B tests on long-term metrics.
    - A popularity fallback when the ranker times out.
- **Validate:**
  - Per-stage latency budget (for example retrieval 20 ms, hydration 30 ms, ranking 40 ms, rerank 10 ms).
  - Per-stage recall (did the item the user eventually engaged with survive retrieval?).
  - Online A/B on retention and watch time.
  - Coverage and diversity metrics.
  - A timeout drill to confirm the fallback.

### Real-world use cases
- **YouTube:** two-stage deep candidate generation plus ranking; watch-time objective; "example age" feature for freshness. Sources: https://research.google/pubs/deep-neural-networks-for-youtube-recommendations/ (PDF: https://static.googleusercontent.com/media/research.google.com/en//pubs/archive/45530.pdf)
- **Instagram Explore:** multi-stage funnel; two-tower for retrieval and first stage, MTML on the top 100; value model; hourly fine-tuning; hundreds of millions of daily visitors. Source: https://engineering.fb.com/2023/08/09/ml-applications/scaling-instagram-explore-recommendations-system/
- **Pinterest Pixie:** real-time random walks on an in-memory graph (3B nodes, 17B edges); 1,200 requests/s per server at 60 ms; more than 80% of engagement. Source: https://arxiv.org/abs/1711.07601. PinSage (graph-convolution embeddings, 7.5B training examples): https://arxiv.org/abs/1806.01973
- **Twitter/X "For You":** Home Mixer stages, about 6,000 features, filters for diversity and seen-dedup. Sources: https://github.com/twitter/the-algorithm/blob/main/home-mixer/README.md and https://blog.x.com/engineering/en_us/topics/open-source/2023/twitter-recommendation-algorithm
  - The X blog states about 1,500 candidates per request, roughly half in-network and half out-of-network. It is bot-blocked, so the writer should verify these figures in a browser before quoting them.
- **Amazon item-to-item CF (2003):** the classic v1, with the similar-items table built offline. Source: https://www.cs.umd.edu/~samir/498/Amazon-Recommendations.pdf

### Numbers to remember
- YouTube funnel: millions → hundreds → dozens (2016 paper).
- Instagram: heavy ranker scores the top 100; models fine-tuned hourly (Meta 2023).
- Twitter Home Mixer: about 6,000 features per candidate (README).
- Pixie: 3B nodes / 17B edges, 1,200 requests/s per server, 60 ms, more than 80% of engagement (arXiv 1711.07601).
- Netflix: about 80% of hours streamed come from recommendations (Gomez-Uribe & Hunt, ACM TMIS 2015).
- HNSW: logarithmic search complexity in practice (arXiv 1603.09320).

### Diagram ideas
1. **dataflow: "The recommendation funnel".**
   - Corpus (10^7–10^9) → Candidate sources (co-occurrence, two-tower ANN, trending, social) → merge/dedup (~1,000s) → light ranker (~500) → feature hydration from the online store → heavy multi-task ranker (~100) → value model → re-rank (seen Bloom filter, diversity, integrity) → top 10–50 to the client.
   - Annotate each stage with a latency budget.
2. **architecture: "Offline / nearline / online".**
   - Offline: event log → training → embeddings → ANN index build → model registry.
   - Nearline: event stream → user-state updater → online feature store.
   - Online: request → retrieval → ranking → rerank → response, with a popularity-cache fallback.

### Verified resources
- Videos:
  - [RecSys 2016: Deep Neural Networks for YouTube Recommendations](https://www.youtube.com/watch?v=WK_Nr4tUtl8): ACM RecSys · the authors present the funnel.
  - [Netflix's Big Bet: One model to rule recommendations, Yesu Feng](https://www.youtube.com/watch?v=AbZ4IYGbfpQ): AI Engineer · where the state of the art is heading.
  - [Bloom Filters: From the First Principles](https://www.youtube.com/watch?v=mItewjU-YG8): Arpit Bhayani · the seen-filter building block.
  - [Recommendation Engine (YouTube, TikTok)](https://www.youtube.com/watch?v=QrZTmiZSRcw): Jordan has no life · interview-style end-to-end design.
- Blogs:
  - [System Design for Recommendations and Search](https://eugeneyan.com/writing/system-design-for-discovery/): Eugene Yan · the offline/online × retrieval/ranking 2×2.
  - [Scaling the Instagram Explore recommendations system](https://engineering.fb.com/2023/08/09/ml-applications/scaling-instagram-explore-recommendations-system/): Meta Engineering.
  - [System Architectures for Personalization and Recommendation](https://netflixtechblog.com/system-architectures-for-personalization-and-recommendation-e081aa94b5d8): Netflix Tech Blog · offline/nearline/online.
  - [How to Fight Clickbait: Meta, LinkedIn & YouTube Case Studies](https://blog.bytebytego.com/p/how-to-fight-clickbait-meta-linkedin): ByteByteGo · why pure CTR fails.
  - [Bloom Filters](https://arpitbhayani.me/blogs/bloom-filters/): Arpit Bhayani.
  - [spotify/annoy](https://github.com/spotify/annoy): Spotify's ANN library.
- Papers:
  - [Deep Neural Networks for YouTube Recommendations (RecSys 2016)](https://research.google/pubs/deep-neural-networks-for-youtube-recommendations/).
  - [Amazon.com Recommendations: Item-to-Item Collaborative Filtering (2003)](https://www.cs.umd.edu/~samir/498/Amazon-Recommendations.pdf).
  - [Pixie: A System for Recommending 3+ Billion Items to 200+ Million Users in Real-Time](https://arxiv.org/abs/1711.07601); [HNSW (Malkov & Yashunin)](https://arxiv.org/abs/1603.09320); [The Netflix Recommender System (ACM TMIS 2015)](https://dl.acm.org/doi/10.1145/2843948).

---

## Stage 9 reading list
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
