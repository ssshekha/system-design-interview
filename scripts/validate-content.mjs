#!/usr/bin/env node
// Validate topic/stage JSON against CONTENT_SPEC.md. Usage: node scripts/validate-content.mjs [key...]  (no args = all)
import fs from 'node:fs'; import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const T = path.join(ROOT, 'content/topics'), S = path.join(ROOT, 'content/stages'), W = path.join(ROOT, 'work/diagrams');
let errors = 0, warns = 0;
const err = (k, m) => { errors++; console.log(`ERR  ${k}: ${m}`); };
const warn = (k, m) => { warns++; console.log(`WARN ${k}: ${m}`); };
const isStr = v => typeof v === 'string' && v.trim().length > 0;
const arr = (v, min, max) => Array.isArray(v) && v.length >= min && (max == null || v.length <= max);
const BAD = /\b(master|slave|whitelist|blacklist)\b/i;
function htmlCheck(k, field, s) {
  if (!isStr(s)) return;
  if (/<script|on\w+=|style=/i.test(s)) err(k, `${field}: script/inline handler/style not allowed`);
  if (/<img/i.test(s)) err(k, `${field}: <img> not allowed (use diagrams)`);
  const open = (s.match(/<(p|ul|ol|li|div|pre|code|strong|em|table)\b[^>]*>/gi) || []).length;
  const close = (s.match(/<\/(p|ul|ol|li|div|pre|code|strong|em|table)>/gi) || []).length;
  if (open !== close) warn(k, `${field}: unbalanced tags (${open} open vs ${close} close)`);
}
function walkStrings(o, f, p = '') { if (typeof o === 'string') f(p, o); else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walkStrings(v, f, p ? `${p}.${k}` : k); }
function diagramOk(k, key, d) {
  if (!d || !isStr(d.id) || !isStr(d.type)) return err(k, 'diagram needs id + type');
  const src = path.join(ROOT, 'diagrams-src', key, `${d.id}.${d.type}.json`);
  if (!fs.existsSync(src)) err(k, `diagram source missing: diagrams-src/${key}/${d.id}.${d.type}.json`);
  for (const ext of ['html', 'light.svg', 'dark.svg']) if (!fs.existsSync(path.join(W, key, `${d.id}.${ext}`))) err(k, `diagram not rendered: work/diagrams/${key}/${d.id}.${ext} (run scripts/diagram.sh)`);
  if (!isStr(d.title) || !isStr(d.caption)) err(k, `diagram ${d.id}: title + caption required`);
}
function topic(key) {
  const f = path.join(T, `${key}.json`); let j;
  try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return err(key, 'cannot parse: ' + e.message); }
  if (j.id?.replace('.', '-') !== key) err(key, `id "${j.id}" does not match file key`);
  for (const fld of ['slug', 'title', 'summary', 'hook', 'intuition']) if (!isStr(j[fld])) err(key, `missing ${fld}`);
  if (j.slug && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(j.slug)) err(key, 'slug must be kebab-case');
  if (j.summary && j.summary.length > 200) warn(key, 'summary > 200 chars');
  if (!Number.isInteger(j.stage)) err(key, 'stage must be integer');
  if (!Number.isFinite(j.readingMinutes)) err(key, 'readingMinutes required');
  if (!arr(j.learningGoals, 3, 6)) err(key, 'learningGoals: 3–6');
  const fp = j.firstPrinciples || {};
  for (const fld of ['deleteFirst', 'essence', 'validate']) if (!isStr(fp[fld])) err(key, `firstPrinciples.${fld} missing`);
  if (!arr(fp.assumptions?.dropped, 1) || !arr(fp.assumptions?.kept, 1)) err(key, 'firstPrinciples.assumptions dropped/kept');
  if (!arr(fp.groundTruths, 2)) err(key, 'firstPrinciples.groundTruths ≥ 2');
  if (!arr(fp.reasonUpward, 3, 6)) err(key, 'firstPrinciples.reasonUpward 3–6');
  (fp.reasonUpward || []).forEach((s, i) => { if (!isStr(s.title) || !isStr(s.text)) err(key, `reasonUpward[${i}] title/text`); });
  if (!arr(j.sections, 3, 8)) err(key, 'sections 3–8');
  const dIds = new Set((j.diagrams || []).map(d => d.id));
  if (!arr(j.diagrams, 1, 2)) err(key, 'diagrams 1–2');
  (j.diagrams || []).forEach(d => diagramOk(key, key, d));
  const used = new Set();
  (j.sections || []).forEach((s, i) => { if (!isStr(s.id) || !isStr(s.heading) || !isStr(s.body)) err(key, `sections[${i}] id/heading/body`);
    if (s.diagram) { if (!dIds.has(s.diagram)) err(key, `sections[${i}] references unknown diagram ${s.diagram}`); used.add(s.diagram); } });
  dIds.forEach(id => { if (!used.has(id)) warn(key, `diagram ${id} not placed in any section (will render at end of sections)`); });
  if (!arr(j.useCases, 2, 5)) err(key, 'useCases 2–5');
  if (!arr(j.numbers, 2, 8)) err(key, 'numbers 2–8');
  if (!arr(j.pitfalls, 2, 6)) err(key, 'pitfalls 2–6');
  if (!arr(j.quiz, 3, 6)) err(key, 'quiz 3–6');
  (j.quiz || []).forEach((q, i) => { if (!isStr(q.q) || !isStr(q.a)) err(key, `quiz[${i}] q/a`); });
  if (!j.lab || !isStr(j.lab.title) || !arr(j.lab.steps, 3) || !arr(j.lab.checks, 1)) err(key, 'lab title/steps(≥3)/checks(≥1)');
  if (!arr(j.keyTakeaways, 3, 6)) err(key, 'keyTakeaways 3–6');
  if (!arr(j.resources?.watch, 1) || !arr(j.resources?.read, 1)) err(key, 'resources.watch and resources.read ≥ 1');
  if (j.tradeoffs && (!arr(j.tradeoffs.headers, 2) || !arr(j.tradeoffs.rows, 1) || j.tradeoffs.rows.some(r => r.length !== j.tradeoffs.headers.length))) err(key, 'tradeoffs rows must match headers');
  walkStrings(j, (p, s) => { if (BAD.test(s)) err(key, `${p}: non-inclusive term "${s.match(BAD)[0]}"`); htmlCheck(key, p, s); });
}
function stage(n) {
  const k = `stage ${n}`; let j;
  try { j = JSON.parse(fs.readFileSync(path.join(S, `${n}.json`), 'utf8')); } catch (e) { return err(k, 'cannot parse: ' + e.message); }
  for (const fld of ['slug', 'badge', 'title', 'question', 'summary', 'overview', 'bridge']) if (!isStr(j[fld])) err(k, `missing ${fld}`);
  if (!arr(j.topics, 1)) err(k, 'topics');
  (j.topics || []).forEach(id => { if (!fs.existsSync(path.join(T, `${id.replace('.', '-')}.json`))) err(k, `topic file missing for ${id}`); });
  if (j.diagram) diagramOk(k, `s${n}`, j.diagram);
  walkStrings(j, (p, s) => { if (BAD.test(s)) err(k, `${p}: non-inclusive term`); htmlCheck(k, p, s); });
}
const args = process.argv.slice(2);
if (args.length) args.forEach(a => /^s?\d+$/.test(a) && !a.includes('-') ? stage(a.replace('s', '')) : topic(a));
else {
  fs.readdirSync(T).filter(f => f.endsWith('.json')).forEach(f => topic(f.replace('.json', '')));
  fs.readdirSync(S).filter(f => f.endsWith('.json')).forEach(f => stage(f.replace('.json', '')));
}
console.log(`\n${errors} error(s), ${warns} warning(s)`); process.exit(errors ? 1 : 0);
