# Content Spec — System Design from First Principles

The site is generated: `node scripts/build.mjs` turns `content/**.json` + rendered diagrams into static pages under `docs/` (served by GitHub Pages). Authors only write JSON and diagram candidates.

## Audience and voice

- A self-learner reading alone, with no instructor. Assume they can code (any backend language) but have never designed a distributed system.
- Every topic must be readable top-to-bottom like a good book chapter: start with a concrete story, build intuition, then rigor.
- Explain every term the first time it appears (inline, one clause). No unexplained acronyms.
- Prefer short paragraphs (2–4 sentences), concrete numbers, and "why" over "what".
- Keep the **First-Principles method** at the heart of each topic (see `firstPrinciples` below). It is the spine of the course: never just list technologies; derive them from constraints.
- Inspiration (do not copy text): Arpit Bhayani's "System Design for Beginners" syllabus and his blog/YouTube, ByteByteGo, Designing Data-Intensive Applications (Kleppmann), Alex Xu's books, donnemartin/system-design-primer, company engineering blogs.
- Inclusive language: primary/replica, leader/follower, allowlist/denylist. Never master/slave, whitelist/blacklist.

## HTML in strings

Fields marked *html* accept inline HTML: `<p>`, `<strong>`, `<em>`, `<code>`, `<ul><li>`, `<ol><li>`, `<pre><code>`, `<br>`, `<sup>`, `<sub>`, `<a href>`, `<table>` (rarely; prefer `tradeoffs`), and callouts:
`<div class="callout tip|warn|note|analogy"><strong>Title</strong><p>…</p></div>`.
Multi-paragraph fields must wrap paragraphs in `<p>`. Escape `&` as `&amp;` and `<` in prose as `&lt;`. No `<script>`, no inline `style`, no images except diagrams (below).

## File: `content/topics/<key>.json`  (key = topic id with dot → dash, e.g. `2-4`)

```jsonc
{
  "id": "2.4",                       // topic id, matches legacy
  "stage": 2,
  "slug": "sharding-and-partitioning", // kebab-case, used in URL
  "title": "Sharding and Partitioning",
  "summary": "One sentence, ≤ 160 chars, used on cards and in search.",
  "readingMinutes": 18,
  "level": "core",                   // "core" | "deep-dive" | "case-study"
  "prerequisites": ["2.1", "2.3"],   // topic ids (may be empty)
  "learningGoals": ["Explain …", "Choose …", "Calculate …"],   // 3–5, start with a verb

  "hook": "html — 1–3 paragraphs: a concrete, realistic scenario that makes the problem felt (numbers!).",
  "intuition": "html — an everyday analogy + plain-language mental model, 1–3 paragraphs. Use a <div class=\"callout analogy\">.",

  "firstPrinciples": {
    "deleteFirst": "html — Phase 0: try deleting the component/technique. When is the simplest thing enough? What concretely breaks that forces it back?",
    "essence": "html — Phase 1: the root problem in one or two sentences (not the symptom).",
    "assumptions": {
      "dropped": ["Common belief we reject — and why (one sentence each)"],
      "kept": ["Constraint we keep because physics/math/business forces it"]
    },
    "groundTruths": [
      { "fact": "Irreducible fact with a number, e.g. 'An SSD random read ≈ 100 µs'", "why": "Why it matters for this topic" }
    ],
    "reasonUpward": [
      // Phase 4: evolve the design from the simplest version. 3–5 steps. Each step fixes the previous step's failure.
      { "title": "v0 — one table on one server", "text": "html", "breaks": "What breaks first, at what number" }
    ],
    "validate": "html — Phase 5: how you prove the design works (metrics, tests, math) and what would break it."
  },

  "sections": [
    // The core teaching body: 3–7 sections. Each explains one concept deeply.
    { "id": "range-vs-hash", "heading": "Range vs hash partitioning", "body": "html", "diagram": "partition-strategies" /* optional diagram id, rendered after body */ }
  ],

  "diagrams": [
    // 1–2 per topic (2 max). Each must exist in diagrams-src/<key>/<id>.<type>.json and be rendered (see Diagrams).
    { "id": "partition-strategies", "type": "architecture", "title": "Range vs hash partitioning", "caption": "One or two sentences: what to notice." }
  ],

  "useCases": [
    // 2–4 real-world uses. Must be accurate and well-known; when unsure, phrase generically ("A large ride-hailing company…").
    { "name": "Instagram user IDs", "scenario": "What problem they had", "how": "html — how this topic solved it, with the trade-off they accepted" }
  ],

  "tradeoffs": {                      // optional but strongly recommended
    "caption": "When to pick which",
    "headers": ["Option", "Great for", "Hurts when", "Example"],
    "rows": [["Range", "…", "…", "…"]]
  },

  "numbers": [                        // 3–6 "numbers to remember"
    { "label": "Postgres comfortable single-node size", "value": "≈ 1–5 TB", "note": "beyond this, vacuum/backup/restore get painful" }
  ],

  "pitfalls": [                       // 3–5
    { "mistake": "Sharding by created_at", "fix": "All writes hit the newest shard (hot spot). Hash the key or add a prefix." }
  ],

  "interview": "html — optional: how this shows up in design interviews and what a strong answer sounds like (short).",

  "quiz": [                           // 3–5 self-check questions, with full answers
    { "q": "Why does adding one node to a modulo-N sharded cluster move almost every key?", "a": "html answer" }
  ],

  "lab": {
    "title": "Build a hash-sharded key-value store",
    "lang": "Python / Go / Node",
    "goal": "html — what you will build and learn",
    "steps": ["html step", "…"],      // 4–8 concrete steps a self-learner can follow
    "checks": ["Observable success criterion", "…"]  // 2–4
  },

  "keyTakeaways": ["5 or fewer crisp sentences"],

  "resources": {
    "watch": [ { "title": "", "channel": "", "url": "", "note": "why watch" } ],  // 2–4, VERIFIED (see below)
    "read":  [ { "title": "", "source": "", "url": "", "note": "" } ]             // 2–4, VERIFIED
  }
}
```

## File: `content/stages/<n>.json`

```jsonc
{
  "n": 2,
  "slug": "databases",
  "badge": "Stage 2 · Storage & Consistency",
  "title": "Databases",
  "question": "Where does data live, and how do we keep it correct and fast as it grows?",
  "summary": "≤ 200 chars for cards.",
  "overview": "html — 2–4 paragraphs: why this stage exists, how its topics connect, what you can do after it.",
  "diagram": { "id": "stage-map", "type": "architecture", "title": "", "caption": "" },  // rendered from diagrams-src/s<n>/stage-map.<type>.json
  "topics": ["2.1", "2.2", "2.3", "2.4", "2.5", "2.6"],
  "bridge": "html — one paragraph: what problem remains that the next stage solves."
}
```

## Diagrams (Archify)

Archify skill: `/tmp/archify-src/archify/archify` (read its `SKILL.md`, `references/authoring-defaults.md`, the Type-router schema + example for your type). Allowed types: `architecture`, `workflow`, `sequence`, `dataflow`, `lifecycle`, `erd`, `class`, `tree`, `timeline`, `waterfall`. Choose the type that best teaches the idea (e.g. sequence for request/response flows, lifecycle for circuit breaker states, dataflow for pipelines, architecture for system topology).

1. Write the candidate to `diagrams-src/<key>/<diagramId>.<type>.json` (`<key>` = topic key like `2-4`, or `s2` for a stage diagram). Set `meta.quality_profile: "showcase"`, `meta.output` to anything (the helper overrides the output path). For architecture use `"layout": {"mode": "auto"}`. Use short labels; put detail in `sublabel` and `explanation`.
2. Render + export with the helper (runs `finalize` with all gates, then exports light & dark SVG):
   `bash scripts/diagram.sh <key> <diagramId> <type>`
3. A non-zero exit means failure: read the printed diagnostics, fix the candidate, rerun. Follow Archify's repair guidance; max ~4 repair rounds per diagram, then simplify the diagram.
4. Outputs land in `work/diagrams/<key>/` (`<id>.html`, `<id>.light.svg`, `<id>.dark.svg`). The build copies them into the site.

## Resource links must be verified

Only include URLs that pass `node scripts/verify-links.mjs content/topics/<key>.json` (YouTube links are checked via oEmbed — the printed title must match what you wrote; other links must return HTTP 2xx/3xx). Use WebSearch/WebFetch to find real links. Prefer: Arpit Bhayani (YouTube + arpitbhayani.me), ByteByteGo (YouTube + blog.bytebytego.com), Hussein Nasser, Gaurav Sen, Martin Kleppmann talks, official docs, original papers, company engineering blogs. If a legacy link fails verification, drop or replace it. Never invent a URL.

## Quality bar (checklist per topic)

- Hook has a concrete number; intuition has an analogy.
- `reasonUpward` really evolves v0 → vN with what breaks at each step.
- At least one worked calculation (in a section or `numbers`).
- Every section answers "why", not only "what".
- 1–2 rendered diagrams referenced from a section.
- Quiz answers are complete enough to learn from.
- `node scripts/validate-content.mjs <key>` passes.
