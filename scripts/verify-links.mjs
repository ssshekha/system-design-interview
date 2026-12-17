#!/usr/bin/env node
// Verify every URL in the given .json/.md files. YouTube via oEmbed (prints real title); others via GET (prints <title>).
// Usage: node scripts/verify-links.mjs <file...>   Exit code 1 if any link fails.
import fs from 'node:fs';
const files = process.argv.slice(2);
if (!files.length) { console.error('usage: verify-links.mjs <file...>'); process.exit(2); }
const urls = new Set();
for (const f of files) {
  const t = fs.readFileSync(f, 'utf8');
  for (const m of t.matchAll(/https?:\/\/[^\s"'<>)\]\\]+/g)) urls.add(m[0].replace(/[.,;:]+$/, ''));
}
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const yt = u => /(?:youtube\.com\/watch|youtu\.be\/|youtube\.com\/(?:live|shorts|playlist))/.test(u);
async function check(u) {
  const ctl = AbortSignal.timeout(20000);
  try {
    if (yt(u)) {
      const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(u), { signal: ctl });
      if (!r.ok) return { ok: false, info: 'youtube oembed ' + r.status + ' (video missing/private)' };
      const j = await r.json();
      return { ok: true, info: `"${j.title}" — ${j.author_name}` };
    }
    const r = await fetch(u, { redirect: 'follow', signal: ctl, headers: { 'user-agent': UA, accept: 'text/html,application/pdf,*/*' } });
    let title = '';
    const ct = r.headers.get('content-type') || '';
    if (ct.includes('html')) { const h = (await r.text()).slice(0, 200000); title = (h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || ''; }
    title = title.replace(/\s+/g, ' ').trim().slice(0, 120);
    // Some sites block bots (403/429) — report as WARN, not hard fail.
    if (r.status === 403 || r.status === 429 || r.status === 999) return { ok: true, warn: true, info: `HTTP ${r.status} (bot-blocked; verify manually)` };
    return { ok: r.ok, info: `HTTP ${r.status}${title ? ' "' + title + '"' : ''}${ct.includes('pdf') ? ' [pdf]' : ''}` };
  } catch (e) { return { ok: false, info: 'ERROR ' + (e.cause?.code || e.name || e.message) }; }
}
let bad = 0; const list = [...urls];
const res = await Promise.all(list.map(check));
list.forEach((u, i) => { const r = res[i]; if (!r.ok) bad++; console.log(`${r.ok ? (r.warn ? 'WARN' : ' OK ') : 'FAIL'}  ${u}\n      ${r.info}`); });
console.log(`\n${list.length - bad}/${list.length} ok`);
process.exit(bad ? 1 : 0);
