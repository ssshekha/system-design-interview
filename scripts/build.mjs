#!/usr/bin/env node
// Static site generator: content/*.json + work/diagrams/** -> docs/ (GitHub Pages root). No dependencies.
// Usage: node scripts/build.mjs [--allow-missing]   (--allow-missing renders placeholders for unwritten topics)
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'docs');
const ALLOW_MISSING = process.argv.includes('--allow-missing');
const SITE = {
  title: 'System Design from First Principles',
  short: 'SD · First Principles',
  description: 'A free, self-paced system design course. 9 stages and 35 topics, each derived from first principles, with diagrams, real-world use cases, quizzes and hands-on labs.',
};

// ---------- helpers ----------
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const readJSON = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const write = (rel, content) => { const f = path.join(OUT, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };
const keyOf = id => String(id).replace('.', '-');
const pad = n => String(n).padStart(2, '0');
const strip = html => String(html ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
const ext = url => ` href="${esc(url)}" target="_blank" rel="noopener noreferrer"`;
const p = html => (/^\s*</.test(html || '') ? html : `<p>${html || ''}</p>`); // wrap bare text in <p>

// ---------- load content ----------
const legacy = Array.from({ length: 9 }, (_, i) => readJSON(path.join(ROOT, 'legacy', `stage-${i + 1}.json`)));
const stages = legacy.map((L, i) => {
  const n = i + 1;
  const f = path.join(ROOT, 'content/stages', `${n}.json`);
  let s = fs.existsSync(f) ? readJSON(f) : null;
  if (!s) {
    if (!ALLOW_MISSING) throw new Error(`missing content/stages/${n}.json (use --allow-missing for a preview build)`);
    s = { n, slug: L.title.split('—')[0].trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), badge: L.badge, title: L.title.split('—')[0].trim(),
      question: L.chainQ, summary: L.sub, overview: `<p>${esc(L.sub)}</p>`, topics: L.topics.map(t => t.id), bridge: '', placeholder: true };
  }
  s.dir = `stages/${pad(n)}-${s.slug}`;
  s.topicObjs = s.topics.map(id => {
    const tf = path.join(ROOT, 'content/topics', `${keyOf(id)}.json`);
    if (fs.existsSync(tf)) return readJSON(tf);
    if (!ALLOW_MISSING) throw new Error(`missing content/topics/${keyOf(id)}.json`);
    const lt = L.topics.find(t => t.id === id);
    return { id, stage: n, slug: lt.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), title: lt.title, summary: strip(lt.problem).slice(0, 160), readingMinutes: 10, placeholder: true };
  });
  s.topicObjs.forEach(t => { t.key = keyOf(t.id); t.file = `${s.dir}/${t.key}-${t.slug}.html`; t.stageObj = s; });
  return s;
});
const allTopics = stages.flatMap(s => s.topicObjs);
const topicById = Object.fromEntries(allTopics.map(t => [t.id, t]));
const totalMinutes = allTopics.reduce((a, t) => a + (t.readingMinutes || 0), 0);

// ---------- diagrams ----------
const usedDiagrams = [];
function diagramFigure(key, d, rel) {
  if (!d) return '';
  const srcDir = path.join(ROOT, 'work/diagrams', key);
  const have = ['html', 'light.svg', 'dark.svg'].every(e => fs.existsSync(path.join(srcDir, `${d.id}.${e}`)));
  if (!have) return ALLOW_MISSING ? `<figure class="diagram missing"><div class="diagram-placeholder">Diagram “${esc(d.title)}” not rendered yet</div></figure>` : (() => { throw new Error(`diagram not rendered: ${key}/${d.id}`); })();
  usedDiagrams.push([key, d.id]);
  const base = `${rel}diagrams/${key}/${d.id}`;
  return `<figure class="diagram" id="fig-${esc(d.id)}">
  <a class="diagram-frame"${ext(base + '.html')} aria-label="Open interactive diagram: ${esc(d.title)}">
    <img class="only-light" src="${base}.light.svg" alt="${esc(d.title)}" loading="lazy" decoding="async">
    <img class="only-dark" src="${base}.dark.svg" alt="${esc(d.title)}" loading="lazy" decoding="async">
  </a>
  <figcaption><strong>${esc(d.title)}.</strong> ${d.caption || ''} <a class="diagram-open"${ext(base + '.html')}>Open interactive diagram ↗</a></figcaption>
</figure>`;
}
function copyDiagrams() {
  const dst = path.join(OUT, 'diagrams');
  fs.rmSync(dst, { recursive: true, force: true });
  for (const [key, id] of usedDiagrams) {
    fs.mkdirSync(path.join(dst, key), { recursive: true });
    for (const e of ['html', 'light.svg', 'dark.svg']) {
      const from = path.join(ROOT, 'work/diagrams', key, `${id}.${e}`), to = path.join(dst, key, `${id}.${e}`);
      if (e.endsWith('svg')) {
        // Keep only the basic-Latin JetBrains Mono subset; drop cyrillic/greek/vietnamese/latin-ext faces (~150 KB per SVG).
        const svg = fs.readFileSync(from, 'utf8').replace(/@font-face\s*\{[^}]*\}/g, b => /U\+0000-00FF/i.test(b) ? b : '');
        fs.writeFileSync(to, svg);
      } else fs.copyFileSync(from, to);
    }
  }
}

// ---------- layout ----------
function sidebar(rel, current) {
  return `<nav class="sidebar" id="sidebar" aria-label="Course contents">
  <div class="sidebar-head"><a href="${rel}index.html" class="sidebar-home">Course home</a><span class="sidebar-progress" data-progress-total="${allTopics.length}"></span></div>
  <a class="side-link${current === 'method' ? ' active' : ''}" href="${rel}method.html">The first-principles method</a>
  ${stages.map(s => {
    const open = current && (current === s.dir || s.topicObjs.some(t => t.file === current));
    return `<details class="side-stage"${open ? ' open' : ''}>
    <summary><span class="side-num">${s.n}</span><span>${esc(s.title)}</span></summary>
    <a class="side-link stage-link${current === s.dir ? ' active' : ''}" href="${rel}${s.dir}/index.html">Stage overview</a>
    ${s.topicObjs.map(t => `<a class="side-link topic-link${current === t.file ? ' active' : ''}" data-topic="${t.id}" href="${rel}${t.file}"><span class="side-id">${t.id}</span>${esc(t.title)}</a>`).join('\n    ')}
  </details>`;
  }).join('\n  ')}
  <a class="side-link${current === 'capstones' ? ' active' : ''}" href="${rel}capstones.html">Capstones &amp; design rubric</a>
  <a class="side-link${current === 'reading' ? ' active' : ''}" href="${rel}reading-list.html">Reading list: blogs &amp; papers</a>
</nav>`;
}

function page({ rel, title, description, current, body, withSidebar = true, bodyClass = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}${title === SITE.title ? '' : ' · ' + SITE.title}</title>
<meta name="description" content="${esc(description || SITE.description)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description || SITE.description)}">
<meta name="theme-color" content="#4338ca">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%234338ca'/%3E%3Ctext x='32' y='42' font-size='28' text-anchor='middle' fill='white' font-family='system-ui' font-weight='700'%3ESD%3C/text%3E%3C/svg%3E">
<script>(function(){try{var t=localStorage.getItem('sdfp-theme');if(!t)t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';document.documentElement.dataset.theme=t}catch(e){}})()</script>
<link rel="stylesheet" href="${rel}assets/site.css">
</head>
<body class="${bodyClass}" data-rel="${rel}">
<a class="skip" href="#main">Skip to content</a>
<header class="topbar">
  ${withSidebar ? '<button class="icon-btn menu-btn" id="menuBtn" aria-label="Toggle course contents" aria-controls="sidebar">☰</button>' : ''}
  <a class="brand" href="${rel}index.html"><span class="brand-mark">SD</span><span class="brand-text">${SITE.title}</span></a>
  <div class="search" role="search">
    <input id="searchInput" type="search" placeholder="Search topics…  ( / )" autocomplete="off" aria-label="Search the course">
    <div id="searchResults" class="search-results" hidden></div>
  </div>
  <button class="icon-btn" id="themeBtn" aria-label="Toggle dark mode" title="Toggle dark mode">◐</button>
</header>
<div class="shell${withSidebar ? ' with-sidebar' : ''}">
  ${withSidebar ? sidebar(rel, current) : ''}
  <main id="main" class="main">
${body}
  </main>
</div>
<footer class="footer">
  <p>${SITE.title} · Free, self-paced, open source. Syllabus inspired by Arpit Bhayani's <em>System Design for Beginners</em>. Diagrams rendered with <a${ext('https://github.com/tt-a1i/archify')}>Archify</a>. Progress is stored only in your browser.</p>
</footer>
<script src="${rel}assets/search-index.js"></script>
<script src="${rel}assets/site.js"></script>
</body>
</html>`;
}

// ---------- topic page ----------
function topicPage(t) {
  const s = t.stageObj, rel = '../../';
  const idx = allTopics.indexOf(t), prev = allTopics[idx - 1], next = allTopics[idx + 1];
  const nav = `<nav class="pager">
    ${prev ? `<a class="pager-prev" href="${rel}${prev.file}"><span>← Previous</span><strong>${prev.id} ${esc(prev.title)}</strong></a>` : `<a class="pager-prev" href="${rel}method.html"><span>← Previous</span><strong>The first-principles method</strong></a>`}
    ${next ? `<a class="pager-next" href="${rel}${next.file}"><span>Next →</span><strong>${next.id} ${esc(next.title)}</strong></a>` : `<a class="pager-next" href="${rel}capstones.html"><span>Next →</span><strong>Capstones &amp; design rubric</strong></a>`}
  </nav>`;
  const crumbs = `<nav class="crumbs" aria-label="Breadcrumb"><a href="${rel}index.html">Home</a> / <a href="${rel}${s.dir}/index.html">Stage ${s.n} · ${esc(s.title)}</a> / <span>${t.id}</span></nav>`;
  if (t.placeholder) {
    return page({ rel, title: `${t.id} ${t.title}`, current: t.file, body: `<article class="article">${crumbs}<h1>${esc(t.title)}</h1><p class="lede">${esc(t.summary)}</p><div class="callout note"><strong>Being written</strong><p>This chapter is not published yet.</p></div>${nav}</article>` });
  }
  const fp = t.firstPrinciples;
  const dmap = Object.fromEntries((t.diagrams || []).map(d => [d.id, d]));
  const placed = new Set((t.sections || []).map(x => x.diagram).filter(Boolean));
  const toc = [];
  const H = (id, label, num) => { toc.push([id, label]); return `<h2 id="${id}">${num ? `<span class="h-num">${num}</span>` : ''}${esc(label)}</h2>`; };

  const prereq = (t.prerequisites || []).map(id => topicById[id]).filter(Boolean);
  let body = `<article class="article" data-topic-page="${t.id}">
${crumbs}
<header class="article-head">
  <p class="eyebrow">Stage ${s.n} · Topic ${t.id}${t.level ? ` · ${esc({ core: 'Core concept', 'deep-dive': 'Deep dive', 'case-study': 'Case study' }[t.level] || t.level)}` : ''}</p>
  <h1>${esc(t.title)}</h1>
  <p class="lede">${esc(t.summary)}</p>
  <div class="meta-row">
    <span class="chip">⏱ ${t.readingMinutes} min read</span>
    ${prereq.length ? `<span class="chip prereq">Before this: ${prereq.map(x => `<a href="${rel}${x.file}">${x.id} ${esc(x.title)}</a>`).join(', ')}</span>` : '<span class="chip">No prerequisites</span>'}
    <button class="chip chip-btn done-toggle" data-topic="${t.id}" type="button">Mark as complete</button>
  </div>
</header>
<div class="goals"><h2 class="goals-title">By the end of this topic you can</h2><ul>${t.learningGoals.map(g => `<li>${g}</li>`).join('')}</ul></div>
<details class="toc-mobile"><summary>On this page</summary><div class="toc-slot"></div></details>
`;
  body += `<section>${H('problem', 'The problem', '1')}${p(t.hook)}</section>`;
  body += `<section>${H('intuition', 'Build the intuition', '2')}${p(t.intuition)}</section>`;
  body += `<section class="fp">${H('first-principles', 'Derive it from first principles', '3')}
  <p class="fp-intro">We apply the course's <a href="${rel}method.html">six-phase method</a>: try to delete it, find the real problem, challenge assumptions, list the ground truths, then build up from the simplest design and validate.</p>
  <ol class="phases">
    <li class="phase"><div class="phase-tag">Phase 0 · Delete first</div>${p(fp.deleteFirst)}</li>
    <li class="phase"><div class="phase-tag">Phase 1 · Problem essence</div>${p(fp.essence)}</li>
    <li class="phase"><div class="phase-tag">Phase 2 · Challenge assumptions</div>
      <div class="assume"><div class="assume-col dropped"><h4>Drop these beliefs</h4><ul>${fp.assumptions.dropped.map(x => `<li>${x}</li>`).join('')}</ul></div>
      <div class="assume-col kept"><h4>Keep these constraints</h4><ul>${fp.assumptions.kept.map(x => `<li>${x}</li>`).join('')}</ul></div></div></li>
    <li class="phase"><div class="phase-tag">Phase 3 · Ground truths</div>
      <table class="truths"><thead><tr><th>Fact</th><th>Why it matters here</th></tr></thead><tbody>${fp.groundTruths.map(g => `<tr><td>${g.fact}</td><td>${g.why}</td></tr>`).join('')}</tbody></table></li>
    <li class="phase"><div class="phase-tag">Phase 4 · Reason upward: evolve the design</div>
      <ol class="evolve">${fp.reasonUpward.map(st => `<li><h4>${esc(st.title)}</h4>${p(st.text)}${st.breaks ? `<p class="breaks"><strong>What breaks:</strong> ${st.breaks}</p>` : ''}</li>`).join('')}</ol></li>
    <li class="phase"><div class="phase-tag">Phase 5 · Validate</div>${p(fp.validate)}</li>
  </ol></section>`;
  body += `<section>${H('concepts', 'Core concepts', '4')}`;
  for (const sec of t.sections) {
    toc.push([sec.id, '— ' + sec.heading]);
    body += `<h3 id="${esc(sec.id)}">${esc(sec.heading)}</h3>${p(sec.body)}${sec.diagram ? diagramFigure(t.key, dmap[sec.diagram], rel) : ''}`;
  }
  for (const d of t.diagrams || []) if (!placed.has(d.id)) body += diagramFigure(t.key, d, rel);
  body += `</section>`;
  body += `<section>${H('use-cases', 'Where you will see this', '5')}<div class="cards">${t.useCases.map(u => `<div class="card usecase"><h4>${esc(u.name)}</h4><p class="muted">${u.scenario}</p>${p(u.how)}</div>`).join('')}</div></section>`;
  let n = 6;
  if (t.tradeoffs) body += `<section>${H('tradeoffs', 'Trade-offs', String(n++))}<div class="table-wrap"><table class="data">${t.tradeoffs.caption ? `<caption>${esc(t.tradeoffs.caption)}</caption>` : ''}<thead><tr>${t.tradeoffs.headers.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${t.tradeoffs.rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>`;
  body += `<section>${H('numbers', 'Numbers to remember', String(n++))}<div class="stats">${t.numbers.map(x => `<div class="stat"><div class="stat-value">${x.value}</div><div class="stat-label">${x.label}</div>${x.note ? `<div class="stat-note">${x.note}</div>` : ''}</div>`).join('')}</div></section>`;
  body += `<section>${H('pitfalls', 'Common mistakes', String(n++))}<ul class="pitfalls">${t.pitfalls.map(x => `<li><strong>✗ ${x.mistake}</strong><span>✓ ${x.fix}</span></li>`).join('')}</ul></section>`;
  if (t.interview) body += `<section>${H('interview', 'In a design interview', String(n++))}${p(t.interview)}</section>`;
  body += `<section>${H('quiz', 'Check your understanding', String(n++))}<p class="muted">Answer in your head (or on paper) before opening each one.</p><div class="quiz">${t.quiz.map((q, i) => `<details class="q"><summary><span class="q-num">Q${i + 1}</span><span class="q-text">${q.q}</span></summary><div class="answer">${p(q.a)}</div></details>`).join('')}</div></section>`;
  const L = t.lab;
  body += `<section>${H('lab', 'Hands-on lab', String(n++))}<div class="lab"><div class="lab-head"><h3>${esc(L.title)}</h3>${L.lang ? `<span class="chip">${esc(L.lang)}</span>` : ''}</div>${p(L.goal)}<h4>Steps</h4><ol>${L.steps.map(x => `<li>${x}</li>`).join('')}</ol><h4>You are done when</h4><ul class="checks">${L.checks.map(x => `<li>${x}</li>`).join('')}</ul></div></section>`;
  body += `<section>${H('takeaways', 'Key takeaways', String(n++))}<ul class="takeaways">${t.keyTakeaways.map(x => `<li>${x}</li>`).join('')}</ul></section>`;
  const R = t.resources;
  body += `<section>${H('resources', 'Go deeper', String(n++))}<div class="res-grid">
    <div><h4>Watch</h4><ul class="res">${R.watch.map(r => `<li><a${ext(r.url)}>${esc(r.title)}</a><span class="muted"> · ${esc(r.channel || '')}</span>${r.note ? `<br><small>${esc(r.note)}</small>` : ''}</li>`).join('')}</ul></div>
    <div><h4>Read</h4><ul class="res">${R.read.map(r => `<li><a${ext(r.url)}>${esc(r.title)}</a><span class="muted"> · ${esc(r.source || r.note || '')}</span>${r.note && r.source ? `<br><small>${esc(r.note)}</small>` : ''}</li>`).join('')}</ul></div>
  </div></section>`;
  body += `<div class="complete-box"><p>Finished reading and tried the lab?</p><button class="btn done-toggle" data-topic="${t.id}" type="button">Mark as complete</button></div>${nav}</article>`;
  const tocHtml = `<aside class="toc" aria-label="On this page"><div class="toc-title">On this page</div><ol>${toc.map(([id, l]) => `<li${l.startsWith('— ') ? ' class="sub"' : ''}><a href="#${esc(id)}">${esc(l.replace(/^— /, ''))}</a></li>`).join('')}</ol></aside>`;
  return page({ rel, title: `${t.id} ${t.title}`, description: t.summary, current: t.file, body: `<div class="article-grid">${body}${tocHtml}</div>`, bodyClass: 'topic' });
}

// ---------- stage page ----------
function stagePage(s) {
  const rel = '../../';
  const i = stages.indexOf(s), prev = stages[i - 1], next = stages[i + 1];
  const mins = s.topicObjs.reduce((a, t) => a + (t.readingMinutes || 0), 0);
  const body = `<article class="article wide">
<nav class="crumbs"><a href="${rel}index.html">Home</a> / <span>Stage ${s.n}</span></nav>
<header class="stage-hero">
  <p class="eyebrow">${esc(s.badge)}</p>
  <h1>${esc(s.title)}</h1>
  <p class="big-q">${esc(s.question)}</p>
  <div class="meta-row"><span class="chip">${s.topicObjs.length} topics</span><span class="chip">≈ ${Math.round(mins / 6) / 10} h reading</span><span class="chip stage-progress" data-stage-topics="${s.topicObjs.map(t => t.id).join(',')}"></span></div>
</header>
<section class="prose">${s.overview}</section>
${s.diagram ? diagramFigure(`s${s.n}`, s.diagram, rel) : ''}
<h2>Topics in this stage</h2>
<ol class="topic-list">
${s.topicObjs.map(t => `<li><a class="topic-card" href="${rel}${t.file}" data-topic="${t.id}">
  <span class="topic-id">${t.id}</span>
  <span class="topic-body"><strong>${esc(t.title)}</strong><span class="muted">${esc(t.summary)}</span></span>
  <span class="topic-meta">${t.readingMinutes} min<span class="done-mark" aria-hidden="true">✓</span></span>
</a></li>`).join('\n')}
</ol>
${s.bridge ? `<div class="callout note"><strong>What's next</strong>${p(s.bridge)}</div>` : ''}
<nav class="pager">
  ${prev ? `<a class="pager-prev" href="${rel}${prev.dir}/index.html"><span>← Stage ${prev.n}</span><strong>${esc(prev.title)}</strong></a>` : `<a class="pager-prev" href="${rel}method.html"><span>← Start here</span><strong>The first-principles method</strong></a>`}
  ${next ? `<a class="pager-next" href="${rel}${next.dir}/index.html"><span>Stage ${next.n} →</span><strong>${esc(next.title)}</strong></a>` : `<a class="pager-next" href="${rel}capstones.html"><span>Finish →</span><strong>Capstones</strong></a>`}
</nav>
</article>`;
  return page({ rel, title: `Stage ${s.n}: ${s.title}`, description: s.summary, current: s.dir, body });
}

// ---------- home ----------
function homePage() {
  const rel = '';
  const body = `<div class="home">
<section class="hero">
  <p class="eyebrow">Free · Self-paced · ${stages.length} stages · ${allTopics.length} topics · ≈ ${Math.round(totalMinutes / 60)} hours</p>
  <h1>Learn system design by <em>deriving</em> it, not memorizing it.</h1>
  <p class="lede">Every topic starts from a real problem, strips away assumptions, and rebuilds the solution from hard numbers. There are diagrams, real-world case studies, self-check quizzes and a hands-on lab for each topic. It is written to be read on your own, start to finish.</p>
  <div class="hero-cta">
    <a class="btn" id="continueBtn" href="${allTopics[0].file}">Start with ${allTopics[0].id}: ${esc(allTopics[0].title)}</a>
    <a class="btn ghost" href="method.html">How the method works</a>
  </div>
  <div class="progress-wide" aria-live="polite"><div class="bar"><span id="homeBar"></span></div><span id="homeProgressText"></span></div>
</section>

<section class="how">
  <h2>How to use this course</h2>
  <div class="cards three">
    <div class="card"><div class="card-icon">①</div><h3>Read in order</h3><p>Each stage solves a problem the previous one created: one server, then storage, caching, async work, failures, scale primitives, and finally full system designs.</p></div>
    <div class="card"><div class="card-icon">②</div><h3>Follow the same six phases</h3><p>Every topic uses the same structure: try to delete it, find the real problem, challenge assumptions, get the ground truths, evolve the design, then validate it. After 35 topics, this becomes your instinct.</p></div>
    <div class="card"><div class="card-icon">③</div><h3>Prove it with a lab</h3><p>Quizzes check understanding. The labs check skill: small builds you run on your laptop that show the idea working, and breaking.</p></div>
  </div>
</section>

<section class="method-strip">
  <h2>The first-principles method, in one line per phase</h2>
  <ol class="phase-strip">
    <li><strong>0 · Delete first</strong><span>Can we not build this at all?</span></li>
    <li><strong>1 · Essence</strong><span>What is the real problem, not the symptom?</span></li>
    <li><strong>2 · Assumptions</strong><span>Which "best practices" are just habits?</span></li>
    <li><strong>3 · Ground truths</strong><span>Physics, math, and numbers we can't argue with.</span></li>
    <li><strong>4 · Reason upward</strong><span>Simplest design first, adding one fix per real failure.</span></li>
    <li><strong>5 · Validate</strong><span>Measure it, and know exactly what breaks it.</span></li>
  </ol>
  <p><a href="method.html">Read the full method with a worked example →</a></p>
</section>

<section class="roadmap">
  <h2>The roadmap</h2>
  <div class="stage-grid">
  ${stages.map(s => `<a class="stage-card" href="${s.dir}/index.html">
    <div class="stage-card-top"><span class="stage-num">${s.n}</span><span class="eyebrow">${esc(s.badge.replace(/^Stage \d+ · /, ''))}</span></div>
    <h3>${esc(s.title)}</h3>
    <p class="muted">${esc(s.question)}</p>
    <ul>${s.topicObjs.map(t => `<li data-topic="${t.id}"><span class="done-mark">✓</span>${t.id} ${esc(t.title)}</li>`).join('')}</ul>
    <div class="mini-bar"><span data-stage-bar="${s.topicObjs.map(t => t.id).join(',')}"></span></div>
  </a>`).join('\n  ')}
  </div>
</section>

<section class="cards two">
  <a class="card link-card" href="capstones.html"><h3>Capstones &amp; 10-point design rubric →</h3><p>Three end-to-end builds that combine the stages, plus a checklist to review any design.</p></a>
  <a class="card link-card" href="reading-list.html"><h3>Reading list: blogs &amp; papers →</h3><p>Curated engineering blogs, classic papers and arXiv research for every stage, with every link checked.</p></a>
</section>
</div>`;
  return page({ rel, title: SITE.title, description: SITE.description, body, withSidebar: false, bodyClass: 'home-page' });
}

// ---------- method page ----------
function methodPage() {
  const rel = '';
  const body = `<article class="article">
<nav class="crumbs"><a href="index.html">Home</a> / <span>Method</span></nav>
<header class="article-head"><p class="eyebrow">Start here · 10 min read</p><h1>The first-principles method</h1>
<p class="lede">Most system design material hands you a finished architecture and a list of buzzwords. This course does the opposite: we start from what is physically and mathematically true and add complexity only when something concrete breaks.</p></header>

<h2>Why first principles?</h2>
<p>"Reasoning by analogy" means copying what others did: <em>Netflix uses microservices, so we should too.</em> It is fast, but it imports their constraints, not yours. Reasoning from first principles means breaking a problem down to facts you can't argue with (RAM is ~1000× faster than SSD, a network round trip across an ocean costs ~100 ms, a disk will eventually fail) and building up from there.</p>
<div class="callout analogy"><strong>Analogy</strong><p>A cook who memorizes recipes can make the dishes in the book. A cook who understands heat, acid, salt and fat can make a good meal from whatever is in the fridge. This course aims to make you the second cook.</p></div>

<h2>The six phases</h2>
<ol class="phases">
  <li class="phase"><div class="phase-tag">Phase 0 · Delete first</div><p>Before adding anything, ask: <strong>what if we don't build this?</strong> One Postgres box handles tens of thousands of simple queries per second. Many systems never need a cache, a queue or shards. A component earns its place only when you can name the number at which the simpler system fails.</p></li>
  <li class="phase"><div class="phase-tag">Phase 1 · Problem essence</div><p>Separate the <em>symptom</em> ("the site is slow") from the <em>root cause</em> ("80% of requests read the same 1% of rows from disk"). Write the essence in one sentence. If you can't, you don't understand the problem yet.</p></li>
  <li class="phase"><div class="phase-tag">Phase 2 · Challenge assumptions</div><p>List what you are taking for granted and sort each item: <strong>drop</strong> it (habit, hype, "everyone does it") or <strong>keep</strong> it (forced by physics, math, law or the business). Watch for three traps: the <em>analogy trap</em> (copying big tech), the <em>complexity trap</em> (believing more parts means more robust) and the <em>legacy trap</em> ("we've always done it this way").</p></li>
  <li class="phase"><div class="phase-tag">Phase 3 · Ground truths</div><p>Write down the irreducible facts, with numbers: latencies, throughput, failure rates, data sizes, and probability laws such as availability multiplying across dependencies. These are your axioms. Everything later must be consistent with them.</p></li>
  <li class="phase"><div class="phase-tag">Phase 4 · Reason upward</div><p>Start from the simplest design (<strong>v0</strong>) and push load or failure at it until something breaks. Add the <em>one</em> mechanism that fixes that break (v1), and repeat. Each component in the final design should trace back to a specific failure it prevents.</p></li>
  <li class="phase"><div class="phase-tag">Phase 5 · Validate</div><p>Prove it: back-of-the-envelope math, load tests, chaos tests and SLOs. Then write down what would break the design, such as a 10× traffic spike, a hot key or a region outage. Knowing your limits is part of the design.</p></li>
</ol>

<h2>A worked example: "Should we add a cache?"</h2>
<ol class="evolve">
  <li><h4>Phase 0: delete</h4><p>Product pages are served from Postgres. At 300 requests/s with a 3 ms indexed lookup, a single 8-core database is ~10% busy. <strong>No cache needed.</strong> We stop here, unless the numbers change.</p></li>
  <li><h4>Phase 1: essence</h4><p>Black Friday: traffic rises to 30,000 requests/s and the database CPU hits 100%. The essence is "the same few thousand product rows are re-read from the database millions of times," not "the DB is slow."</p></li>
  <li><h4>Phase 2: assumptions</h4><p>Drop "caches are always good" (they add staleness and a new failure mode). Keep "prices must be accurate at checkout" (business rule).</p></li>
  <li><h4>Phase 3: ground truths</h4><p>A Redis GET takes ~0.2–0.5 ms over the network; 10,000 products × 5 KB = 50 MB, which fits in RAM trivially; read:write ratio ≈ 1000:1.</p></li>
  <li><h4>Phase 4: reason upward</h4><p>v1: cache-aside with a 60 s TTL takes the database from 30k to ~300 reads/s. That breaks when a popular key expires and 5,000 requests stampede the DB, so v2 adds request coalescing and jittered TTLs. Checkout still reads the price from the DB: accuracy is kept where it matters.</p></li>
  <li><h4>Phase 5: validate</h4><p>Load test at 2× peak; watch hit ratio (> 95%), DB CPU (&lt; 50%), p99 latency. Known breaking point: a cold cache after a Redis restart, so we pre-warm the top 1,000 keys.</p></li>
</ol>

<h2>How each topic page is laid out</h2>
<table class="data"><thead><tr><th>Section</th><th>What it gives you</th></tr></thead><tbody>
<tr><td>The problem</td><td>A concrete scenario with numbers, so you feel why the topic exists.</td></tr>
<tr><td>Build the intuition</td><td>An everyday analogy and a plain-language mental model.</td></tr>
<tr><td>Derive it from first principles</td><td>The six phases applied to this topic, including the design evolving v0 → vN.</td></tr>
<tr><td>Core concepts + diagrams</td><td>The depth. Click any diagram to open an interactive version.</td></tr>
<tr><td>Where you will see this</td><td>Real-world use cases from companies and well-known systems.</td></tr>
<tr><td>Trade-offs · Numbers · Mistakes</td><td>The things you'll need in real decisions and interviews.</td></tr>
<tr><td>Quiz · Lab · Takeaways</td><td>Self-checks, a build you run yourself, and a summary to revisit.</td></tr>
</tbody></table>
<div class="callout tip"><strong>Study tip</strong><p>Read the topic, close the tab, and try to redraw the main diagram from memory, explaining each box with the failure it prevents. If you can, mark the topic complete.</p></div>
<nav class="pager"><a class="pager-prev" href="index.html"><span>← Home</span><strong>Course overview</strong></a><a class="pager-next" href="${allTopics[0].file}"><span>Next →</span><strong>${allTopics[0].id} ${esc(allTopics[0].title)}</strong></a></nav>
</article>`;
  return page({ rel, title: 'The first-principles method', current: 'method', body });
}

// ---------- capstones ----------
function capstonesPage() {
  const rel = '';
  const rubric = readJSON(path.join(ROOT, 'legacy/rubric.json'));
  const caps = fs.existsSync(path.join(ROOT, 'content/capstones.json')) ? readJSON(path.join(ROOT, 'content/capstones.json')) : [
    { title: 'Global flash-sale engine', brief: 'Sell 100,000 units to 10M concurrent shoppers with zero overselling, search kept in sync through CDC, atomic rate limiting, and synchronous fraud scoring.', stages: [2, 3, 5, 7, 8, 9], build: 'Prototype checkout concurrency with Redis + Lua (or SELECT … FOR UPDATE) and load-test until you can prove stock never goes negative.' },
    { title: 'Real-time anomaly & trends pipeline', brief: 'Ingest 500k telemetry events/sec, deduplicate with Bloom filters, track top-K bursts with a Count-Min Sketch, and serve live rankings.', stages: [4, 5, 6, 7], build: 'Replay synthetic spike traffic through Kafka (or a local queue) into a sliding-window Count-Min Sketch + heap, and compare against exact counts.' },
    { title: 'Multi-region code-snippet platform', brief: 'Support multi-file snippets, copy-on-write forks, unguessable secret links, async secret scanning, and read-your-writes consistency.', stages: [2, 5, 6, 8, 9], build: 'Separate a metadata table (SQLite/Postgres) from content-addressed blob storage on disk, then add forks that share blobs.' },
  ];
  const body = `<article class="article">
<nav class="crumbs"><a href="index.html">Home</a> / <span>Capstones</span></nav>
<header class="article-head"><p class="eyebrow">Final integration</p><h1>Capstones &amp; the design rubric</h1>
<p class="lede">Combine everything into end-to-end designs, then score them against ten first-principles checks. Do these after Stage 9, or whenever you want to test yourself.</p></header>
<h2>How to run a capstone on your own</h2>
<ol><li>Write the requirements and non-functional targets (users, QPS, latency, consistency) on one page.</li><li>Do the back-of-the-envelope math before drawing anything.</li><li>Draw v0, the simplest thing that could work, then evolve it one failure at a time, as in every topic.</li><li>Score your design with the rubric below. Anything you can't tick is your next study topic.</li><li>Build the "prove it" prototype.</li></ol>
<div class="cards">${caps.map((c, i) => `<div class="card capstone"><div class="eyebrow">Capstone ${i + 1}</div><h3>${esc(c.title)}</h3><p>${c.brief}</p><p class="muted">Uses stages: ${c.stages.map(n => { const s = stages[n - 1]; return `<a href="${s.dir}/index.html">${n}</a>`; }).join(' · ')}</p><p><strong>Prove it:</strong> ${c.build}</p></div>`).join('')}</div>
<h2 id="rubric">10-point design rubric <span class="chip" id="rubricScore">0 / 10</span></h2>
<p class="muted">Use it on your capstones, on designs at work, or on interview answers. Your ticks are saved in this browser.</p>
<ol class="rubric">${rubric.map(([h, d], i) => `<li><label><input type="checkbox" data-rubric="${i}"><span><strong>${esc(h)}</strong><br>${esc(d)}</span></label></li>`).join('')}</ol>
<button class="btn ghost" id="rubricReset" type="button">Reset rubric</button>
</article>`;
  return page({ rel, title: 'Capstones & design rubric', current: 'capstones', body });
}

// ---------- reading list (compiled from research/stage-N.md "reading list" sections) ----------
function mdInline(s) {
  return esc(s).replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (_, t, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>');
}
function readingSections() {
  const out = [];
  for (const s of stages) {
    const f = path.join(ROOT, 'research', `stage-${s.n}.md`);
    if (!fs.existsSync(f)) continue;
    const md = fs.readFileSync(f, 'utf8');
    const m = md.match(/^##\s+Stage\s+\d+\s+reading list[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/im);
    if (!m) continue;
    const items = m[1].split('\n').filter(l => /^\s*[-*]\s+\[/.test(l)).map(l => l.replace(/^\s*[-*]\s+/, ''));
    out.push({ s, items });
  }
  return out;
}
function readingPage() {
  const rel = '';
  const secs = readingSections();
  const extra = fs.existsSync(path.join(ROOT, 'content/reading-list.json')) ? readJSON(path.join(ROOT, 'content/reading-list.json')) : null;
  const body = `<article class="article">
<nav class="crumbs"><a href="index.html">Home</a> / <span>Reading list</span></nav>
<header class="article-head"><p class="eyebrow">Go deeper</p><h1>Reading list: blogs &amp; papers</h1>
<p class="lede">The best long-form material behind each stage: engineering blogs, foundational papers and arXiv research. Every link was checked when the course was built. Each topic page also has its own "Go deeper" list.</p></header>
${extra ? `<h2>Start with these</h2><ul class="res">${extra.essentials.map(r => `<li><a${ext(r.url)}>${esc(r.title)}</a><span class="muted"> · ${esc(r.source)}</span><br><small>${esc(r.why)}</small></li>`).join('')}</ul>` : ''}
${extra && extra.arxiv ? `<h2 id="arxiv">Research papers on arXiv</h2><p class="muted">Free, open-access papers behind techniques taught in the course. Read the abstract and introduction first; skim the evaluation.</p><ul class="res">${extra.arxiv.map(r => `<li><a${ext(r.url)}>${esc(r.title)}</a><span class="muted"> · Stage ${r.stage}</span><br><small>${esc(r.why)}</small></li>`).join('')}</ul>` : ''}
<h2>Best reading for each stage</h2>
${secs.length ? secs.map(({ s, items }) => `<h2 id="stage-${s.n}">Stage ${s.n} · ${esc(s.title)}</h2><ul class="res">${items.map(i => `<li>${mdInline(i)}</li>`).join('')}</ul>`).join('\n') : '<p class="muted">Reading list is being compiled.</p>'}
</article>`;
  return page({ rel, title: 'Reading list: blogs & papers', current: 'reading', body });
}

// ---------- search index ----------
function searchIndex() {
  const items = [];
  for (const s of stages) {
    items.push({ t: `Stage ${s.n}: ${s.title}`, s: s.question, u: `${s.dir}/index.html`, k: 'stage', x: strip(s.overview).slice(0, 400) });
    for (const t of s.topicObjs) items.push({ t: `${t.id} ${t.title}`, s: t.summary, u: t.file, k: 'topic',
      x: [(t.sections || []).map(x => x.heading).join(' · '), (t.useCases || []).map(u => u.name).join(' · '), strip(t.hook || '').slice(0, 300)].join(' ') });
  }
  items.push({ t: 'The first-principles method', s: 'Six phases used in every topic', u: 'method.html', k: 'page', x: 'delete first essence assumptions ground truths reason upward validate' });
  items.push({ t: 'Capstones & design rubric', s: 'End-to-end builds and a 10-point checklist', u: 'capstones.html', k: 'page', x: 'flash sale trends gist rubric' });
  items.push({ t: 'Reading list: blogs & papers', s: 'Curated engineering blogs, classic papers, arXiv', u: 'reading-list.html', k: 'page', x: 'papers arxiv dynamo bigtable spanner raft kafka' });
  return `window.SDFP_SEARCH=${JSON.stringify(items)};window.SDFP_TOPICS=${JSON.stringify(allTopics.map(t => ({ id: t.id, u: t.file, t: t.title })))};`;
}

// ---------- build ----------
fs.mkdirSync(OUT, { recursive: true });
for (const f of ['index.html', 'method.html', 'capstones.html', 'reading-list.html', '404.html']) fs.rmSync(path.join(OUT, f), { force: true });
fs.rmSync(path.join(OUT, 'stages'), { recursive: true, force: true });
write('index.html', homePage());
write('method.html', methodPage());
for (const s of stages) { write(`${s.dir}/index.html`, stagePage(s)); for (const t of s.topicObjs) write(t.file, topicPage(t)); }
write('capstones.html', capstonesPage());
write('reading-list.html', readingPage());
write('404.html', `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found</title>
<style>body{font:17px/1.6 system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 20px;color:#1d2433}a{color:#4338ca}</style></head>
<body><h1>Page not found</h1><p>That page doesn't exist. <a id="home" href="/">Go to the course home</a>.</p>
<script>var p=location.pathname.split('/');if(/github\\.io$/.test(location.hostname)&&p[1])document.getElementById('home').href='/'+p[1]+'/';</script></body></html>`);
write('assets/search-index.js', searchIndex());
for (const f of ['site.css', 'site.js']) fs.copyFileSync(path.join(ROOT, 'scripts/assets', f), path.join(OUT, 'assets', f));
copyDiagrams();
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');

// ---------- README reading list (between markers) ----------
(function updateReadme() {
  const f = path.join(ROOT, 'README.md');
  if (!fs.existsSync(f)) return;
  const md = fs.readFileSync(f, 'utf8');
  const a = '<!-- reading-list:start -->', b = '<!-- reading-list:end -->';
  if (!md.includes(a) || !md.includes(b)) return;
  const extra = fs.existsSync(path.join(ROOT, 'content/reading-list.json')) ? readJSON(path.join(ROOT, 'content/reading-list.json')) : null;
  let out = '\n';
  if (extra) {
    out += '### Start here\n\n' + extra.essentials.map(r => `- [${r.title}](${r.url}) (${r.source}). ${r.why}`).join('\n') + '\n\n';
    out += '### Research papers on arXiv\n\n' + extra.arxiv.map(r => `- [${r.title}](${r.url}) (Stage ${r.stage}). ${r.why}`).join('\n') + '\n\n';
  }
  for (const { s, items } of readingSections()) out += `### Stage ${s.n} · ${s.title}\n\n` + items.map(i => '- ' + i).join('\n') + '\n\n';
  fs.writeFileSync(f, md.slice(0, md.indexOf(a) + a.length) + out + md.slice(md.indexOf(b)));
})();
const placeholders = allTopics.filter(t => t.placeholder).length;
console.log(`Built ${allTopics.length} topic pages (${placeholders} placeholders), ${stages.length} stage pages, ${usedDiagrams.length} diagrams -> docs/`);
