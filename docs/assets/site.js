/* System Design from First Principles — site behaviour (theme, progress, search, toc, rubric). No dependencies. */
(function () {
  'use strict';
  var rel = document.body.getAttribute('data-rel') || '';
  var KEY = 'sdfp-progress-v1', RUBRIC = 'sdfp-rubric-v1';
  function load(k) { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch (e) { return {}; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  var done = load(KEY);

  // ---- theme
  var themeBtn = document.getElementById('themeBtn');
  if (themeBtn) themeBtn.addEventListener('click', function () {
    var t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('sdfp-theme', t); } catch (e) {}
  });

  // ---- mobile nav
  var menuBtn = document.getElementById('menuBtn');
  if (menuBtn) menuBtn.addEventListener('click', function () { document.body.classList.toggle('nav-open'); });
  document.addEventListener('click', function (e) {
    if (document.body.classList.contains('nav-open') && !e.target.closest('.sidebar') && !e.target.closest('#menuBtn')) document.body.classList.remove('nav-open');
  });

  // ---- progress
  var topics = window.SDFP_TOPICS || [];
  function paint() {
    var n = 0; topics.forEach(function (t) { if (done[t.id]) n++; });
    document.querySelectorAll('[data-topic]').forEach(function (el) {
      var id = el.getAttribute('data-topic'), d = !!done[id];
      if (el.classList.contains('done-toggle')) { el.classList.toggle('is-done', d); el.textContent = d ? '✓ Completed' : 'Mark as complete'; }
      else el.classList.toggle('done', d);
    });
    document.querySelectorAll('[data-progress-total]').forEach(function (el) { el.textContent = n + ' / ' + topics.length + ' done'; });
    document.querySelectorAll('[data-stage-topics]').forEach(function (el) {
      var ids = el.getAttribute('data-stage-topics').split(','), c = ids.filter(function (i) { return done[i]; }).length;
      el.textContent = c + ' / ' + ids.length + ' complete';
    });
    document.querySelectorAll('[data-stage-bar]').forEach(function (el) {
      var ids = el.getAttribute('data-stage-bar').split(','), c = ids.filter(function (i) { return done[i]; }).length;
      el.style.width = (100 * c / ids.length) + '%';
    });
    var bar = document.getElementById('homeBar'), txt = document.getElementById('homeProgressText');
    if (bar) bar.style.width = (topics.length ? 100 * n / topics.length : 0) + '%';
    if (txt) txt.textContent = n ? n + ' of ' + topics.length + ' topics complete' : 'Your progress is saved in this browser';
    var cont = document.getElementById('continueBtn');
    if (cont && n) {
      var next = topics.filter(function (t) { return !done[t.id]; })[0];
      if (next) { cont.href = rel + next.u; cont.textContent = 'Continue with ' + next.id + ': ' + next.t; }
      else { cont.href = rel + 'capstones.html'; cont.textContent = 'All topics done. Try the capstones'; }
    }
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('.done-toggle'); if (!b) return;
    var id = b.getAttribute('data-topic');
    if (done[id]) delete done[id]; else done[id] = Date.now();
    save(KEY, done); paint();
  });
  paint();

  // ---- search
  var input = document.getElementById('searchInput'), box = document.getElementById('searchResults');
  var idx = (window.SDFP_SEARCH || []).map(function (it) { it._h = (it.t + ' ' + it.s + ' ' + it.x).toLowerCase(); return it; });
  var sel = -1;
  function render(q) {
    q = q.trim().toLowerCase();
    if (!q) { box.hidden = true; return; }
    var terms = q.split(/\s+/);
    var hits = idx.map(function (it) {
      var score = 0, ok = terms.every(function (t) { return it._h.indexOf(t) >= 0; });
      if (!ok) return null;
      terms.forEach(function (t) { if (it.t.toLowerCase().indexOf(t) >= 0) score += 5; if (it.s.toLowerCase().indexOf(t) >= 0) score += 2; });
      if (it.k === 'topic') score += 1;
      return { it: it, score: score };
    }).filter(Boolean).sort(function (a, b) { return b.score - a.score; }).slice(0, 10);
    sel = -1;
    box.innerHTML = hits.length ? hits.map(function (h) {
      return '<a href="' + rel + h.it.u + '"><span class="kind">' + h.it.k + '</span>' + escapeHtml(h.it.t) + '<small>' + escapeHtml(h.it.s) + '</small></a>';
    }).join('') : '<div style="padding:10px 12px;color:var(--muted)">No matches</div>';
    box.hidden = false;
  }
  function escapeHtml(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  if (input) {
    input.addEventListener('input', function () { render(input.value); });
    input.addEventListener('keydown', function (e) {
      var links = box.querySelectorAll('a');
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); if (!links.length) return;
        sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length;
        links.forEach(function (l, i) { l.classList.toggle('sel', i === sel); });
      } else if (e.key === 'Enter') { var l = links[sel >= 0 ? sel : 0]; if (l) location.href = l.href; }
      else if (e.key === 'Escape') { box.hidden = true; input.blur(); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === '/' && document.activeElement !== input && !/input|textarea/i.test(document.activeElement.tagName)) { e.preventDefault(); input.focus(); }
    });
    document.addEventListener('click', function (e) { if (!e.target.closest('.search')) box.hidden = true; });
  }

  // ---- toc: mobile copy + scrollspy
  var toc = document.querySelector('.toc ol'), slot = document.querySelector('.toc-slot');
  if (toc && slot) slot.appendChild(toc.cloneNode(true));
  if (toc && 'IntersectionObserver' in window) {
    var links = {}; toc.querySelectorAll('a').forEach(function (a) { links[a.getAttribute('href').slice(1)] = a; });
    var obs = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting && links[en.target.id]) {
          toc.querySelectorAll('a.active').forEach(function (a) { a.classList.remove('active'); });
          links[en.target.id].classList.add('active');
        }
      });
    }, { rootMargin: '-80px 0px -70% 0px' });
    Object.keys(links).forEach(function (id) { var el = document.getElementById(id); if (el) obs.observe(el); });
  }

  // ---- rubric
  var rub = load(RUBRIC), boxes = document.querySelectorAll('[data-rubric]'), score = document.getElementById('rubricScore');
  function paintRubric() { var n = 0; boxes.forEach(function (b) { b.checked = !!rub[b.dataset.rubric]; if (b.checked) n++; }); if (score) score.textContent = n + ' / ' + boxes.length; }
  boxes.forEach(function (b) { b.addEventListener('change', function () { if (b.checked) rub[b.dataset.rubric] = 1; else delete rub[b.dataset.rubric]; save(RUBRIC, rub); paintRubric(); }); });
  var reset = document.getElementById('rubricReset'); if (reset) reset.addEventListener('click', function () { rub = {}; save(RUBRIC, rub); paintRubric(); });
  paintRubric();

  // ---- sidebar: keep active link visible
  var sb = document.querySelector('.sidebar'), act = sb && sb.querySelector('.side-link.active'); if (act) sb.scrollTop = act.offsetTop - sb.clientHeight / 2;
})();
