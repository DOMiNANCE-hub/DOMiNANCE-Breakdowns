#!/usr/bin/env node
/*
 * Browser regression suite for DOMiNANCE Breakdowns (every chapter of every subject).
 *
 * Run from the repository root:  node tests/browser_smoke.js
 * Requires the `playwright` package and a Chromium build (installed in CI).
 *
 * The suite serves the repository itself and blocks every external request
 * (fonts, Wikimedia images, YouTube), so results never depend on the network.
 * Failures are collected and reported together; the process exits 1 if any occur.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium, devices } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const WIDTHS = [320, 360, 390, 768, 1280];
const failures = [];
let passes = 0;

function check(condition, message) {
  if (condition) passes += 1;
  else failures.push(message);
  return condition;
}
const section = name => console.log(`\n▶ ${name}`);

// ---------- tiny static server (no dependencies) ----------
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2' };
function serve() {
  const server = http.createServer((req, res) => {
    // The same files at / (the site's own address) and at /breakdowns/ (inside the app, which owns /).
    const urlPath = decodeURIComponent(req.url.split('?')[0]).replace(/^\/breakdowns(?=\/)/, '');
    const file = path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end('not found'); return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function newPage(browser, base, options = {}) {
  const { initScript, ...contextOptions } = options;
  const context = await browser.newContext(contextOptions);
  if (initScript) await context.addInitScript(initScript);
  await context.route('**/*', route => (route.request().url().startsWith(base) ? route.continue() : route.abort()));
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.pageErrors = [];
  page.on('pageerror', e => page.pageErrors.push(e.message));
  return page;
}

async function openRoute(page, base, hash) {
  if (!page.url().startsWith(base)) await page.goto(base + '/' + hash, { waitUntil: 'load' });
  else await page.evaluate(h => { location.hash = h; }, hash);
  // Chapters are downloaded on demand: wait until the route has finished rendering.
  await page.waitForFunction(h => document.getElementById('main')?.dataset.route === h, hash, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(60);
}


// Reading options are behind the Aa button in the header.
// Understanding Checks: on phones they open in their own sheet; on wider screens they sit in the page.
// Answers the first question of the first check and returns whether its explanation opened.
async function answerFirstCheck(page) {
  const launch = page.locator('.check-launch').first();
  const sheeted = await launch.isVisible().catch(() => false);
  if (sheeted) { await launch.click(); await page.waitForTimeout(260); }
  const scope = sheeted ? page.locator('.check-sheet') : page.locator('.article-text');
  // Answer the first question, whatever its kind (multiple choice, recall-first or written answer).
  const details = scope.locator('details:not(.figure-attribution)').first();
  const question = details.locator('xpath=preceding-sibling::p[1]');
  const reveal = question.locator('.recall-reveal');
  if (await reveal.count()) await reveal.click();
  const option = question.locator('button.mcq-option').first();
  if (await option.count()) await option.click();
  else await details.locator('summary').click();
  const opened = await details.evaluate(d => d.open);
  if (sheeted) { await page.locator('.check-sheet .cs-done').click(); await page.waitForTimeout(260); }
  return opened;
}
async function openReader(page) {
  const toggle = page.locator('.reader-toggle');
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}
// Choose something in the Aa panel, then close it so that the chapter is free to use.
async function choose(page, selector) {
  await openReader(page);
  await page.locator('.reader-panel ' + selector).click();
  await page.keyboard.press('Escape');
}

const GUARDS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'content_guards.json'), 'utf8'));
const subjectOf = {};   // slug → subject route, filled from the catalogue
const chapterUrl = slug => `#/physiology/${subjectOf[slug] || 'cvs'}/` + slug;

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();

  // Chapter catalogue straight from the bundle the site uses.
  const probe = await newPage(browser, base);
  await probe.goto(base + '/', { waitUntil: 'load' });
  // The site loads chapters on demand; the full bundle (built alongside) gives the test catalogue in one go.
  await probe.addScriptTag({ url: base + '/content.js' });
  const topics = await probe.evaluate(() => window.DOMINANCE_TOPICS.map(t => {
    const doc = new DOMParser().parseFromString(t.html, 'text/html');
    const checks = [...doc.querySelectorAll('details')].filter(d => !d.classList.contains('figure-attribution')).length;
    // Last words of the chapter as rendered, independent of the search index being tested.
    const words = doc.body.textContent.replace(/\s+/g, ' ').trim().split(' ');
    return { slug: t.slug, subject: t.subject || 'cvs', title: t.title, checks, tail: words.slice(-6).join(' ').toLowerCase() };
  }));
  await probe.context().close();
  topics.forEach(t => { subjectOf[t.slug] = t.subject; });
  check(topics.length === GUARDS.expected_chapters, `catalogue has ${topics.length} chapters, expected ${GUARDS.expected_chapters}`);
  check(topics.filter(t => t.subject === 'cvs').length === 27, 'CVS should keep its 27 chapters');

  // ---------- 1. Every chapter at every width ----------
  section('All chapters render inside the article at 320–1280 px');
  for (const width of WIDTHS) {
    const page = await newPage(browser, base, { viewport: { width, height: 800 } });
    for (const t of topics) {
      await openRoute(page, base, chapterUrl(t.slug));
      const r = await page.evaluate(() => {
        const sheet = document.querySelector('.article-sheet');
        const text = document.querySelector('.article-text');
        const checks = [...document.querySelectorAll('#main details')].filter(d => !d.classList.contains('figure-attribution'));
        return {
          h1: document.querySelector('.article-sheet h1')?.textContent.trim(),
          overflow: document.documentElement.scrollWidth - innerWidth,
          articleTexts: document.querySelectorAll('.article-text').length,
          checksInside: checks.filter(d => text?.contains(d)).length,
          checksOutside: checks.filter(d => !text?.contains(d)).length,
          headingsOutside: [...(sheet?.querySelectorAll('h2') || [])].filter(h => !text.contains(h) && !h.closest('.article-end')).length,
          strayAfterSheet: sheet ? [...sheet.parentElement.children].filter(e => !e.matches('.article-sheet, .toc')).length : -1,
          missingAlt: [...(text?.querySelectorAll('img') || [])].filter(i => !(i.getAttribute('alt') || '').trim()).length,
          unzoomable: [...(text?.querySelectorAll('figure img') || [])].filter(i => !i.closest('.figure-zoom, .media-resource')).length,
          bigPicture: document.querySelectorAll('.article-text #big-picture').length,
          duplicateIds: (ids => ids.filter((x, i) => ids.indexOf(x) !== i))([...document.querySelectorAll('.article-text [id]')].filter(e => !e.closest('svg')).map(e => e.id)),
        };
      });
      const where = `${t.slug} @${width}px`;
      check(page.pageErrors.length === 0, `${where}: page errors ${page.pageErrors.join('; ')}`);
      page.pageErrors.length = 0;
      check(r.h1 === t.title, `${where}: heading "${r.h1}" ≠ "${t.title}"`);
      check(r.overflow <= 2, `${where}: horizontal overflow ${r.overflow}px`);
      check(r.articleTexts === 1, `${where}: ${r.articleTexts} .article-text containers`);
      check(r.checksInside === t.checks && r.checksOutside === 0,
        `${where}: ${r.checksInside}/${t.checks} checks inside article, ${r.checksOutside} outside`);
      check(r.headingsOutside === 0 && r.strayAfterSheet === 0,
        `${where}: content escaped the article (${r.headingsOutside} headings outside .article-text, ${r.strayAfterSheet} stray blocks)`);
      check(r.missingAlt === 0, `${where}: ${r.missingAlt} images without alt text`);
      check(r.unzoomable === 0, `${where}: ${r.unzoomable} figure images without the enlarge control`);
      check(r.bigPicture === 1, `${where}: ${r.bigPicture} big pictures, expected 1`);
      check(!r.duplicateIds.length, `${where}: ids used twice: ${r.duplicateIds.join(', ')}`);
    }
    await page.context().close();
    console.log(`  ${width}px: ${topics.length} chapters checked`);
  }

  // ---------- 2. Real phone emulation (touch, device pixel ratio, mobile viewport) ----------
  section('Phone emulation (Pixel 7, iPhone 13 viewport)');
  for (const name of ['Pixel 7', 'iPhone 13']) {
    const { defaultBrowserType, ...device } = devices[name];
    const page = await newPage(browser, base, device);
    for (const t of topics) {
      await openRoute(page, base, chapterUrl(t.slug));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      check(overflow <= 2, `${t.slug} on ${name}: horizontal overflow ${overflow}px`);
    }
    await openRoute(page, base, chapterUrl('cardiac-cycle'));
    check(await answerFirstCheck(page), `${name}: answering a check did not reveal its explanation`);
    check(await page.locator('.check-sheet').evaluate(el => el.hidden) && /answered/.test(await page.locator('.check-launch .cl-sub').first().innerText()),
      `${name}: the question sheet did not close and record the answer`);
    // Understanding Checks open in a sheet: the back button closes it and keeps the reading position.
    const launch = page.locator('.check-launch').nth(1);
    await launch.evaluate(el => el.scrollIntoView({block: 'center', behavior: 'instant'}));
    const y = await page.evaluate(() => scrollY);
    await launch.tap(); await page.waitForTimeout(260);
    check(await page.locator('.check-sheet').isVisible(), `${name}: tapping a check card did not open the questions`);
    await page.goBack(); await page.waitForTimeout(300);
    check(await page.locator('.check-sheet').evaluate(el => el.hidden) && /cardiac-cycle$/.test(await page.evaluate(() => location.hash)) && Math.abs(await page.evaluate(() => scrollY) - y) < 3,
      `${name}: Back did not close the questions in place`);
    // Videos open in their own full-screen window.
    const play = page.locator('button[data-media-action="play-video"]').first();
    await play.evaluate(el => el.scrollIntoView({block: 'center', behavior: 'instant'}));
    await play.tap(); await page.waitForTimeout(200);
    check(await page.locator('.video-viewer iframe[src*="youtube-nocookie.com/embed/"]').count() === 1, `${name}: the video did not open in its own window`);
    await page.locator('.video-viewer .vv-close').tap(); await page.waitForTimeout(200);
    check(await page.locator('.video-viewer').count() === 0 && /cardiac-cycle$/.test(await page.evaluate(() => location.hash)), `${name}: closing the video window failed`);
    check(page.pageErrors.length === 0, `${name}: page errors ${page.pageErrors.join('; ')}`);
    await page.context().close();
    console.log(`  ${name}: ${topics.length} chapters checked`);
  }

  // ---------- Understanding Check on desktop ----------
  section('Desktop Understanding Checks: compact launcher, focused dialog, answer state and Escape');
  {
    const page = await newPage(browser, base, { viewport: { width: 1280, height: 800 } });
    await openRoute(page, base, chapterUrl('cardiac-cycle'));
    const launch = page.locator('.article-sheet .check-launch').first();
    check(await launch.isVisible(), 'desktop Understanding Check launcher is not visible');
    check(!(await page.locator('.article-sheet .check-body').first().isVisible()),
      'desktop Understanding Check questions should not appear inline in the notes');
    await launch.click();
    const dialog = page.locator('.check-sheet[role="dialog"]');
    check(await dialog.isVisible(), 'desktop Understanding Check window did not open');
    check(await dialog.getAttribute('aria-modal') === 'true', 'desktop Understanding Check missing modal semantics');
    const first = dialog.locator('button.mcq-option').first();
    if (await first.count()) {
      await first.click();
      check(await dialog.locator('details:not(.figure-attribution)').first().evaluate(e => e.open),
        'Understanding Check answer feedback did not open');
    } else {
      await dialog.locator('details:not(.figure-attribution) summary').first().click();
    }
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    check(!(await dialog.isVisible()), 'Escape did not close the desktop Understanding Check');
    await launch.click();
    check(await dialog.locator('details:not(.figure-attribution)').first().evaluate(e => e.open),
      'Understanding Check lost its answer when reopened');
    await dialog.locator('.cs-done').click();
    await page.waitForTimeout(300);
    check(page.pageErrors.length === 0, 'desktop Understanding Check browser errors');
    await page.context().close();
  }

  // ---------- 3. The reader ----------
  section('Reader: contents, reading options, saved place and Back');
  // A real pointer press: Playwright's own click scrolls the page when the target sits in the sticky header.
  const tap = async (page, selector) => { const r = await page.locator(selector).first().boundingBox(); await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2); await page.waitForTimeout(80); };
  const drawn = async page => { await page.waitForSelector('.article-sheet:not(.is-skeleton)'); await page.waitForTimeout(500); };
  const fresh = async (page, url) => { await page.goto('about:blank'); await page.goto(url, { waitUntil: 'load' }); await drawn(page); };
  // The first block under the header: what the student is reading, and where it stands.
  const reading = page => page.evaluate(() => {
    for (const e of document.querySelectorAll('.article-text>:is(p,h2,figure,section,.teaching-widget),.article-text>:is(ol,ul)>li')) { const r = e.getBoundingClientRect(); if (r.bottom > 74) return { text: e.textContent.trim().slice(0, 50), top: Math.round(r.top) }; }
    return { text: '', top: 0 };
  });
  const same = (a, b, px = 4) => a.text === b.text && Math.abs(a.top - b.top) <= px;
  for (const [width, height] of [[320, 640], [390, 844], [820, 1180], [1280, 850]]) {
    const page = await newPage(browser, base, { viewport: { width, height }, reducedMotion: 'reduce' });
    const at = `@${width}`;
    const wheel = async y => { await page.mouse.move(width / 2 - 60, height / 2); await page.mouse.wheel(0, y); await page.waitForTimeout(450); };
    await fresh(page, base + '/' + chapterUrl('ecg'));
    check(await page.locator('.brand,.breadcrumb,.tabbar').count() === 0 && (await page.locator('.reader-title .rt-name').innerText()) === 'Electrocardiography and Basic Rhythms', `reader ${at}: the header should hold Back and the chapter title only`);
    check(/Chapter 6 of 27/.test(await page.locator('.reader-title small').innerText()), `reader ${at}: chapter number missing under the title`);
    await wheel(3000);
    check(await page.locator('.reader-title small').isHidden() && await page.locator('.top-back').isVisible(), `reader ${at}: the subtitle should give way on scroll, not Back or the title`);
    const start = await reading(page);
    for (const option of ['[data-reader-font="serif"]', '[data-reader-space="relaxed"]', '[data-reader-bg="sepia"]']) {
      await tap(page, '.reader-toggle'); await tap(page, option); await page.keyboard.press('Escape');
      check((await reading(page)).text === start.text, `reader ${at}: ${option} moved the page away from the paragraph`);
    }
    await tap(page, '.reader-toggle'); await page.locator('#reader-size').fill('120'); await page.keyboard.press('Escape');
    check((await reading(page)).text === start.text && await page.locator('html').getAttribute('data-reader-scale') === '120', `reader ${at}: larger text moved the page away from the paragraph`);
    await wheel(30);
    const left = await reading(page);
    await page.reload(); await drawn(page);
    check(same(left, await reading(page)), `reader ${at}: reload lost the place`);
    check(await page.locator('html').getAttribute('data-reader-font') === 'serif', `reader ${at}: reading options did not persist`);
    await page.setViewportSize({ width: height, height: width }); await page.waitForTimeout(350);
    check((await reading(page)).text === left.text, `reader ${at}: turning the device lost the paragraph`);
    await page.setViewportSize({ width, height }); await page.waitForTimeout(350);
    await fresh(page, base + '/' + chapterUrl('ecg'));
    check((await reading(page)).text === left.text, `reader ${at}: opening the chapter again did not return to the place`);
    await page.locator('.dom-toast button').first().click(); await page.waitForTimeout(350);
    check(await page.evaluate(() => scrollY) === 0, `reader ${at}: "Start from the top" did not`);
    // Contents: numbered, the current section marked, direct jumps.
    await fresh(page, base + '/' + chapterUrl('cardiac-cycle') + '?section=3-filling-how-blood-enters-the-relaxed-ventricle');
    check(/^3\./.test((await reading(page)).text), `reader ${at}: a section link opened somewhere else`);
    await page.locator('.reader-title').focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
    check(await page.evaluate(() => document.activeElement.matches('.reader-sheet a.is-active[aria-current]') && document.activeElement.textContent.startsWith('3')), `reader ${at}: contents did not open on the current section`);
    check(await page.locator('.reader-sheet .sheet-list li').count() === 13, `reader ${at}: contents should list the big picture and 12 sections`);
    await page.keyboard.press('Escape');
    check(await page.evaluate(() => document.activeElement.classList.contains('reader-title')), `reader ${at}: focus was lost when contents closed`);
    await tap(page, '.reader-title'); await page.locator('.reader-sheet a', { hasText: 'The whole cycle on one map' }).click(); await page.waitForTimeout(400);
    check(/^8\./.test((await reading(page)).text), `reader ${at}: contents did not jump to section 8`);
    // Back: within the chapter, from another chapter, and after Next.
    await wheel(300);
    const here = await reading(page);
    const cross = async slug => { await page.evaluate(h => { const a = document.createElement('a'); a.href = h; document.querySelector('.article-text').append(a); a.click(); a.remove(); }, chapterUrl(slug)); await page.waitForTimeout(100); await drawn(page); };
    await cross('cardiac-cycle?section=2-the-one-rule-every-valve-follows');
    check(/^2\./.test((await reading(page)).text), `reader ${at}: a link inside the chapter did not move to its section`);
    await tap(page, '.top-back'); await page.waitForTimeout(400);
    check(same(here, await reading(page)), `reader ${at}: Back inside the chapter lost the place`);
    await cross('shock'); await wheel(900);
    await tap(page, '.top-back'); await drawn(page);
    check(same(here, await reading(page)), `reader ${at}: Back from another chapter lost the place`);
    await page.evaluate(() => document.querySelector('.end-row[data-turn]').click()); await page.waitForTimeout(100); await drawn(page);
    check(/heart-sounds/.test(await page.evaluate(() => location.hash)) && await page.evaluate(() => scrollY) === 0, `reader ${at}: Next should open the next chapter at its start`);
    // Records from older versions, and links to sections that no longer exist.
    await page.evaluate(() => { localStorage.clear(); localStorage.setItem('dom-last', JSON.stringify({ slug: 'shock', id: '4-how-the-body-fights-back', at: 5 })); localStorage.setItem('dom-reader-mode', 'presentation'); localStorage.setItem('dom-completed', '["ecg"]'); });
    await fresh(page, base + '/' + chapterUrl('shock'));
    check(/^4\./.test((await reading(page)).text) && await page.evaluate(() => localStorage['dom-completed'] === '["ecg"]' && JSON.parse(localStorage['dom-places']).shock.id.startsWith('4-')), `reader ${at}: the place saved by the older version was lost`);
    await page.keyboard.press(']'); await page.waitForTimeout(350);
    check(/^5\./.test((await reading(page)).text), `reader ${at}: ] did not go to the next section`);
    await fresh(page, base + '/' + chapterUrl('edema') + '?section=a-section-that-is-gone');
    check(await page.locator('.article-sheet > h1').count() === 1, `reader ${at}: a missing anchor broke the chapter`);
    check(page.pageErrors.length === 0, `reader ${at}: page errors ${page.pageErrors.join('; ')}`);
    await page.context().close();
  }

  // ---------- 3b. Reading tools ----------
  section('Reading tools: highlight, note, copy, card and definitions');
  for (const phone of [true, false]) {
    const page = await newPage(browser, base, phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 850 } });
    const at = phone ? 'phone' : 'computer';
    await fresh(page, base + '/breakdowns/' + chapterUrl('cardiac-cycle'));
    await page.waitForSelector('.article-text .glossary-trigger');
    const words = () => page.evaluate(() => document.querySelector('.article-text').textContent);
    const text = await words();
    const select = async (from, a, to, b) => {
      await page.evaluate(([from, a, to, b]) => {
        const ps = [...document.querySelectorAll('.article-text>p')].filter(x => x.textContent.length > 120);
        const point = (el, k) => { const w = document.createTreeWalker(el, 4); for (let n = w.nextNode(); n; n = w.nextNode()) { if (k <= n.data.length) return [n, k]; k -= n.data.length; } };
        ps[from].scrollIntoView({ block: 'center', behavior: 'instant' });
        const r = document.createRange(), s = getSelection(); r.setStart(...point(ps[from], a)); r.setEnd(...point(ps[to], b)); s.removeAllRanges(); s.addRange(r);
      }, [from, a, to, b]);
      await page.waitForTimeout(300);
    };
    await select(0, 4, 0, 60); await page.locator('[data-dm="mark"]').click();
    await select(0, 80, 1, 40); await page.locator('[data-dm="note"]').click();
    await page.locator('#dm-text').fill('my <b>note</b>'); await page.locator('.dm-dialog [data-do="save"]').click();
    check(await page.locator('.dm-mark.has-note').count() >= 2 && await words() === text, `reading tools ${at}: a note over two paragraphs failed or changed the text`);
    await select(2, 0, 2, 40); await page.locator('[data-dm="card"]').click();
    await page.locator('#dm-f').fill('Question'); await page.locator('.dm-dialog [data-do="save"]').click();
    await page.locator('.article-text .glossary-trigger').first().click(); await page.waitForTimeout(100);
    await page.locator('.gl-save').click(); await page.locator('.gl-save').click();
    const saved = await page.evaluate(() => ({ box: JSON.parse(localStorage['dq.cardinbox']), terms: JSON.parse(localStorage['dq.terms']) }));
    check(saved.box.map(c => c.deck).join() === 'From reading,Glossary terms' && saved.box.every(c => c.topic === 'cardiac-cycle') && saved.terms[0] === saved.box[1].g, `reading tools ${at}: cards were not saved once each (${JSON.stringify(saved)})`);
    await page.keyboard.press('Escape');
    await page.reload(); await page.waitForSelector('.dm-mark.has-note');
    await tap(page, '.reader-more'); await page.locator('[data-more="notes"]').click();
    check(await page.locator('.dm-list li').count() === 2 && await page.locator('.dm-list b').count() === 0, `reading tools ${at}: the list of notes is wrong or not escaped`);
    await page.locator('.dm-list button').nth(1).click(); await page.waitForTimeout(100); await page.keyboard.press('Enter');
    await page.locator('.dm-dialog [data-do="remove"]').click();
    check(await page.locator('.dm-mark.has-note').count() === 0 && await words() === text, `reading tools ${at}: removing a note left something behind`);
    check(page.pageErrors.length === 0, `reading tools ${at}: page errors ${page.pageErrors.join('; ')}`);
    await page.context().close();
  }

  // ---------- 3c. The end of a chapter ----------
  section('End of a chapter: Understanding Check first, then what to do next');
  {
    const page = await newPage(browser, base, { viewport: { width: 390, height: 844 } });
    await page.route('**/data/learn.json', r => r.fulfill({ json: { 'hb2/physiology': { 'cardiac-cycle': { summary: { min: 4 }, check: { n: 6, min: 5 } } } } }));
    await fresh(page, base + '/breakdowns/' + chapterUrl('cardiac-cycle'));
    const primary = page.locator('.end-check .btn-primary');
    check(await primary.getAttribute('href') === '/#/hb2/physiology/check/cardiac-cycle' && /6 questions · about 5 min/.test(await page.locator('.end-check').innerText()), 'end of chapter: the check is not offered with its count and time');
    await primary.evaluate(e => e.scrollIntoView({ block: 'center', behavior: 'instant' })); await page.waitForTimeout(450);
    const where = await primary.evaluate(e => e.getBoundingClientRect().top);
    await primary.click(); await page.waitForTimeout(200); await page.goBack(); await drawn(page); await page.waitForTimeout(300);
    check(Math.abs(await primary.evaluate(e => e.getBoundingClientRect().top) - where) < 6, 'end of chapter: Back from the check lost the place');
    check(await page.locator('.end-row[data-turn]').count() === 1, 'end of chapter: the next chapter should always be open to the student');
    await page.locator('.end-later').click();
    const rows = await page.locator('.end-row').evaluateAll(a => a.map(x => x.getAttribute('href')));
    check(rows.join() === ['/#/hb2/physiology/summary/cardiac-cycle', '/#/hb2/physiology/study/cardiac-cycle', chapterUrl('heart-sounds'), '/#/hb2/physiology/check/cardiac-cycle'].join(), `end of chapter: after "later" the choices are ${rows.join()}`);
    await page.reload(); await drawn(page);
    check(await page.locator('.end-check').count() === 0, 'end of chapter: "I’ll do this later" was forgotten');
    await page.evaluate(() => localStorage.setItem('dq.learn', JSON.stringify({ 'hb2/physiology/cardiac-cycle': { done: 1, passed: true, got: 5, total: 6 } })));
    await page.reload(); await drawn(page);
    check(/Passed · last score 5 of 6/.test(await page.locator('.chapter-next').innerText()), 'end of chapter: the last result is not shown');
    await tap(page, '.reader-mark');
    check(await page.evaluate(() => { const m = JSON.parse(localStorage['dq.marks']); return m.length === 1 && m[0].c === 'hb2/physiology' && m[0].s === 'cardiac-cycle'; }) && await page.locator('.reader-mark').getAttribute('aria-pressed') === 'true', 'bookmark was not saved where Study reads it');
    await tap(page, '.reader-mark');
    check(await page.evaluate(() => localStorage['dq.marks']) === '[]', 'bookmark was not removed');
    // No check or summary for this chapter: nothing is offered that does not exist.
    await openRoute(page, base + '/breakdowns', chapterUrl('shock')); await drawn(page);
    check(await page.locator('.end-check, a[href*="/check/"], a[href*="/summary/"]').count() === 0, 'end of chapter: something that does not exist is offered');
    check(page.pageErrors.length === 0, `end of chapter: page errors ${page.pageErrors.join('; ')}`);
    await page.context().close();
  }

  // Keep the responsive fraction checks after merging new media/reading styles from main.
  // ---------- 4. Equations ----------
  section('Equations retain stacked fractions and scripts on small screens');
  for (const width of [320, 360, 390, 768]) {
    const page = await newPage(browser, base, { viewport: { width, height: 800 } });
    for (const slug of ['cardiac-cycle', 'blood-pressure', 'cardiac-output', 'hemodynamics', 'co-measurement', 'ecg']) {
      await openRoute(page, base, chapterUrl(slug));
      const rows = await page.evaluate(() => [...document.querySelectorAll('.equation-block')].map(el => {
        const f = el.querySelector('.equation-formula');
        const fractions = [...el.querySelectorAll('.eq-fraction')];
        return {
          text: f?.getAttribute('aria-label') || '',
          right: el.getBoundingClientRect().right,
          height: f?.getBoundingClientRect().height || 0,
          hasMath: !!el.querySelector('math'),
          hasLayout: !!f?.querySelector('.eq-layout'),
          fractionCount: fractions.length,
          fractionsHaveBars: fractions.every(fr => {
            const top = fr.querySelector('.eq-numerator');
            const bottom = fr.querySelector('.eq-denominator');
            return !!(top && bottom && top.getBoundingClientRect().width > 0 &&
              parseFloat(getComputedStyle(top).borderBottomWidth) > 0);
          }),
          hasSup: !!el.querySelector('.eq-script > sup'),
          hasSub: !!el.querySelector('.eq-script > sub')
        };
      }));
      check(rows.length > 0, `${slug} @${width}: no equation blocks`);
      check(!rows.some(x => !x.text || x.hasMath || !x.hasLayout || !x.fractionsHaveBars || x.right > width + 2 || x.height > 170),
        `${slug} @${width}: badly rendered equation ${JSON.stringify(rows)}`);
      const texts = rows.map(r => r.text);
      if (slug === 'cardiac-cycle') {
        check(texts.some(x => x.includes('SV = EDV − ESV')), `stroke volume equation missing @${width}`);
        check(rows.some(x => x.text.startsWith('EF = ') && x.fractionCount > 0), `ejection fraction needs a stacked bar @${width}`);
      }
      if (slug === 'co-measurement') {
        check(texts.some(x => x.includes('V̇O₂ = CO × (CₐO₂ − CᵥO₂)')), `Fick oxygen balance missing @${width}`);
        check(texts.some(x => x.startsWith('CO = ') && x.includes('divided by')), `Fick output formula missing @${width}`);
      }
      if (slug === 'hemodynamics') {
        check(rows.some(x => x.fractionCount > 0 && x.hasSup), `Poiseuille needs fraction and superscript @${width}`);
      }
      if (slug === 'ecg') {
        check(rows.some(x => x.hasSub), `ECG lead subscripts missing @${width}`);
        check(rows.some(x => x.fractionCount > 0), `ECG rate fraction missing @${width}`);
      }
      if (slug === 'cardiac-output') {
        check(rows.some(x => x.text.startsWith('CI = ') && x.fractionCount > 0), `cardiac index fraction missing @${width}`);
      }
    }
    check(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 2,
      `equations @${width}: page overflow`);
    await page.context().close();
  }

  // ---------- 5. Home, library, lecture pages and search ----------
  section('Home, CVS library, lecture pages and search');
  {
    const page = await newPage(browser, base, { viewport: { width: 390, height: 800 } });
    await page.goto(base + '/#/', { waitUntil: 'load' });
    check((await page.locator('h1').innerText()) === 'Breakdowns', 'platform home heading missing');
    check(await page.locator('.platform-available').count() === 2 && await page.locator('.platform-available[href="#/physiology/cvs"]').count() === 1, 'CVS and Respiratory system cards missing');
    await page.locator('.platform-available[href="#/physiology/cvs"]').click(); await page.waitForTimeout(60);
    check((await page.locator('h1').innerText()).includes('Cardiovascular Physiology'), 'CVS landing heading missing');
    check((await page.locator('#main .lead').first().innerText()).includes('6 lecture documents'), 'CVS lecture count missing');
    check(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 2, 'CVS landing overflows');

    const lectures = await page.locator('.lecture-card').evaluateAll(cards => cards.map(c => c.getAttribute('href')));
    // Lecture 5 repeats Circulation 3's slides, so the two share one card; its own page still opens.
    check(lectures.length === 5, `expected 5 lecture cards, found ${lectures.length}`);
    check(/Same slides as Lecture 5/.test(await page.locator('.lecture-card[href$="circulation-3"]').innerText()), 'Circulation 3 card should name Lecture 5');
    await page.locator('#search').fill('lecture 5');
    check(await page.locator('.lecture-card[href$="circulation-3"]').count() === 1, 'searching "lecture 5" should find the shared Homeostasis card');
    await page.locator('#search').fill('');
    for (const href of [...lectures, '#/physiology/cvs/lecture/lecture-5']) {
      await openRoute(page, base, href);
      const info = await page.evaluate(() => ({
        h1: document.querySelector('h1')?.textContent || '',
        rows: [...document.querySelectorAll('.lecture-row')].map(a => a.getAttribute('href')),
        overflow: document.documentElement.scrollWidth - innerWidth,
      }));
      check(info.h1 && info.rows.length > 0, `${href}: lecture page has no topic rows`);
      check(info.overflow <= 2, `${href}: lecture page overflows by ${info.overflow}px`);
      for (const row of info.rows) {
        const slug = row.split('?')[0].split('/').pop();
        check(topics.some(t => t.slug === slug), `${href}: links to unknown chapter ${slug}`);
      }
      if (info.rows[0]) {
        await openRoute(page, base, info.rows[0]);
        check(await page.locator('.reader-title small').textContent().then(b => b.includes(info.h1.trim())),
          `${href}: chapter opened from lecture does not name the lecture`);
      }
    }

    // Topic view, filters and full-text search (including the end of every chapter).
    await openRoute(page, base, '#/physiology/cvs?view=topics');
    await page.goto(base + '/#/physiology/cvs?view=topics', { waitUntil: 'load' });
    check(await page.locator('.topic-card').count() === 27, 'topic view does not list 27 chapters');
    await page.locator('[data-group="Regional"]').click();
    check(await page.locator('.topic-card').count() === 6, 'Regional filter does not show 6 chapters');
    await page.locator('[data-group="All"]').click();
    const search = async term => {
      await page.fill('#search', term);
      await page.waitForFunction(() => window.DOM_SEARCH, null, { timeout: 5000 }).catch(() => {});   // full-text index loads on first search
      await page.waitForTimeout(20);
      return page.locator('.topic-card h3').allTextContents();
    };
    check((await search('Bainbridge')).includes('Cardiovascular Reflexes'), 'search for "Bainbridge" failed');
    for (const t of topics.filter(t => t.subject === 'cvs')) {
      check((await search(t.tail)).includes(t.title), `${t.slug}: search cannot find text at the end of the chapter ("${t.tail}")`);
    }
    check((await search('zzzz-no-such-topic')).length === 0 && await page.locator('.empty').count() === 1, 'empty search state missing');
    check(page.pageErrors.length === 0, `library: page errors ${page.pageErrors.join('; ')}`);

    // Deep links, unknown routes and wordmark.
    await page.goto(base + '/#/physiology/cvs/heart-sounds', { waitUntil: 'load' });
    check((await page.locator('h1').first().innerText()).includes('Heart Sounds'), 'deep link to Heart Sounds failed');
    await page.locator('.top-back').click(); await page.waitForTimeout(60);
    await page.locator('.top-back').click(); await page.waitForTimeout(60);
    check((await page.locator('h1').innerText()) === 'Breakdowns', 'the back arrow did not lead from a chapter to its subject and then home');
    await openRoute(page, base, '#/no/such/route');
    check((await page.locator('h1').innerText()) === 'Breakdowns', 'unknown route does not fall back to home');
    await page.context().close();
  }

  // ---------- 5b. Inside the DOMiNANCE app, at /breakdowns/ ----------
  section('Inside the app: look, tab bar, way back, reading options and progress from the old address');
  {
    const app = base + '/breakdowns/';
    const looks = { 'dq.theme': '"dark"', 'dq.colour': '"eden"', 'dq.text': '"large"', 'dq.save.hb2/physiology': '{"answers":{"q1":"A"}}' };
    const page = await newPage(browser, base, { viewport: { width: 390, height: 800 } });
    await page.goto(app, { waitUntil: 'load' });
    await page.evaluate(x => Object.entries(x).forEach(([k, v]) => localStorage.setItem(k, v)), looks);
    await page.reload({ waitUntil: 'load' });
    const html = page.locator('html');
    check(await html.getAttribute('data-theme') === 'dark' && await html.getAttribute('data-colour') === 'eden', 'in app: the app\'s theme and colour are not followed');
    check(await page.locator('#theme-toggle').count() === 0 && await page.locator('.brand').count() === 0, 'in app: the old header should be gone');
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const route of ['#/', '#/physiology/cvs', '#/physiology/respiratory', '#/physiology/cvs/lecture/circulation-1', '#/practice']) {
        await openRoute(page, app.slice(0, -1), route);
        check(await page.locator('.tabbar a').count() === 5 && await page.locator('.tabbar a[aria-current="page"][href="/#/study"]').count() === 1, `in app ${route}: tab bar with Study lit is missing`);
        check(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, `in app ${route} @${width}: overflows`);
      }
    }
    await page.setViewportSize({ width: 390, height: 800 });
    // Opened from a topic: Back returns to that topic, and after moving on, to the topic of the chapter being read.
    const topic = '#/hb2/physiology/study/cardiac-cycle';
    await page.goto(app + '?back=' + encodeURIComponent(topic) + chapterUrl('cardiac-cycle'), { waitUntil: 'load' });
    await page.waitForSelector('.article-sheet:not(.is-skeleton)');
    check(await page.locator('.top-back').getAttribute('href') === '/' + topic, 'in app: Back does not return to the topic');
    check(await page.locator('.tabbar').count() === 0, 'in app: the tab bar should hide while reading');
    check(await html.getAttribute('data-reader-scale') === '110', 'in app: reading does not start at the app\'s text size');
    check(await page.locator('.end-row[href*="/study/"]').getAttribute('href') === '/' + topic, 'in app: Practise does not open the topic');
    await openRoute(page, base, chapterUrl('ecg'));
    check(await page.locator('.top-back').getAttribute('href') === '/' + topic, 'in app: Back from the next chapter should still lead to where reading began');
    const deck = '#/hb2/physiology/cards?deck=cv&at=12';
    await page.goto(app + '?back=' + encodeURIComponent(deck) + chapterUrl('ecg'), { waitUntil: 'load' });
    check(await page.locator('.top-back').getAttribute('href') === '/' + deck, 'in app: Back does not return to a live card');
    for (const bad of ['https://example.com', '//example.com', 'javascript:alert(1)', '#/"onclick="x']) {
      await page.goto(app + '?back=' + encodeURIComponent(bad) + chapterUrl('shock'), { waitUntil: 'load' });
      await page.waitForSelector('.article-sheet:not(.is-skeleton)');
      check(await page.locator('.top-back').getAttribute('href') === '/#/hb2/physiology/study/shock', `in app: unsafe way back accepted (${bad})`);
    }
    // Reading options change the reader only.
    await choose(page, '[data-reader-bg="sepia"]');
    await choose(page, '[data-reader-space="relaxed"]');
    check(await html.getAttribute('data-bg') === 'sepia' && await html.getAttribute('data-theme') === 'light', 'in app: sepia background not applied');
    await openRoute(page, base, '#/physiology/cvs');
    check(await html.getAttribute('data-bg') === null && await html.getAttribute('data-theme') === 'dark', 'in app: the reading background leaked out of the reader');
    await openRoute(page, base, chapterUrl('shock'));
    check(await html.getAttribute('data-bg') === 'sepia' && await html.getAttribute('data-reader-space') === 'relaxed', 'in app: reading options were not remembered');
    const after = await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.startsWith('dq.'))));
    check(JSON.stringify(Object.entries(after).sort()) === JSON.stringify(Object.entries(looks).sort()), 'in app: the app\'s own saved data was changed');
    check(page.pageErrors.length === 0, `in app: page errors ${page.pageErrors.join('; ')}`);
    await page.context().close();

    // Offline inside the app: only the reader's own caches, and an opened chapter reopens.
    const off = await newPage(browser, base, { viewport: { width: 390, height: 800 } });
    await off.goto(app + chapterUrl('cardiac-cycle'), { waitUntil: 'load' });
    await off.waitForSelector('.article-sheet:not(.is-skeleton)');
    check(await off.evaluate(() => navigator.serviceWorker.ready.then(r => new URL(r.scope).pathname)) === '/breakdowns/', 'in app: the service worker reaches outside /breakdowns/');
    // The app's own service worker at / already controls a first visit here. That is not an update.
    const first = await browser.newContext({ viewport: { width: 390, height: 800 } }), fp = await first.newPage();
    await fp.goto(base + '/', { waitUntil: 'load' });
    await fp.waitForFunction(() => navigator.serviceWorker.controller);
    await fp.goto(app, { waitUntil: 'load' });
    await fp.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.includes('/breakdowns/'));
    await fp.waitForTimeout(300);
    check(await fp.locator('.dom-toast').count() === 0, 'in app: a first visit offers "New content is available"');
    await first.close();
    await off.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 5000 }).catch(() => {});
    await off.reload({ waitUntil: 'load' }); await off.waitForSelector('.article-sheet:not(.is-skeleton)'); await off.waitForTimeout(300);
    check((await off.evaluate(() => caches.keys())).every(k => k.startsWith('dom-')), 'in app: unexpected cache names');
    await off.context().setOffline(true);
    await off.reload({ waitUntil: 'load' }); await off.waitForTimeout(400);
    check(await off.locator('.article-sheet:not(.is-skeleton) > h1').count() === 1, 'in app: an opened chapter did not reopen offline');
    await off.context().close();

    // Progress saved at the old address joins what the app already has; nothing is lost on either side.
    const old = await newPage(browser, base, { viewport: { width: 390, height: 800 } });
    await old.goto(base + '/', { waitUntil: 'load' });
    check(await old.locator('.move-card').count() === 0, 'the offer to move should stay off until release');
    await old.evaluate(() => { const s = (k, v) => localStorage.setItem(k, JSON.stringify(v)); s('dom-completed', ['ecg', 'shock']); s('dom-last', { slug: 'ecg', id: '', at: 2000 }); s('dom-test-circulation-1', { best: 80, last: 60, run: { ids: ['x'], done: false } }); localStorage.setItem('dom-reader-scale', '120'); localStorage.setItem('dom-events', '[1]'); });
    await old.goto(base + '/?move=1' + chapterUrl('shock'), { waitUntil: 'load' });
    await old.waitForSelector('.move-card');
    const link = await old.locator('.move-card a').evaluate(a => { a.addEventListener('click', e => e.preventDefault()); a.click(); return a.href; });
    await old.context().close();
    check(link.startsWith('https://dominance-q-bank.vercel.app/breakdowns/#/move/'), 'the move link opens the wrong address');
    const moved = await newPage(browser, base, { viewport: { width: 390, height: 800 } });
    await moved.goto(app, { waitUntil: 'load' });
    await moved.evaluate(() => { localStorage.setItem('dom-completed', '["ecg","edema"]'); localStorage.setItem('dom-last', '{"slug":"edema","id":"","at":3000}'); localStorage.setItem('dom-test-circulation-1', '{"best":90,"last":90,"run":null}'); });
    await moved.goto('about:blank');
    await moved.goto(app + new URL(link).hash, { waitUntil: 'load' });
    await moved.waitForSelector('.article-sheet:not(.is-skeleton)');
    const got = await moved.evaluate(() => ({ hash: location.hash, done: JSON.parse(localStorage['dom-completed']).sort().join(), test: JSON.parse(localStorage['dom-test-circulation-1']), last: JSON.parse(localStorage['dom-last']).at, scale: localStorage['dom-reader-scale'], events: localStorage['dom-events'] || '' }));
    check(got.hash === chapterUrl('shock') && got.done === 'ecg,edema,shock' && got.test.best === 90 && got.test.last === 90 && got.test.run?.ids[0] === 'x' && got.last >= 3000 && got.scale === '120' && !got.events.includes('[1'),
      `moved progress is wrong: ${JSON.stringify(got)}`);
    await moved.goto('about:blank');
    await moved.goto(app + '#/move/not-a-real-link', { waitUntil: 'load' });
    check((await moved.locator('h1').innerText()) === 'Breakdowns' && (await moved.evaluate(() => JSON.parse(localStorage['dom-completed']).length)) === 3, 'a damaged move link should change nothing');
    check(moved.pageErrors.length === 0, `move: page errors ${moved.pageErrors.join('; ')}`);
    await moved.context().close();
  }

  // ---------- 6. Theme, reviewed status, glossary ----------
  section('Theme, reviewed status and glossary');
  {
    const page = await newPage(browser, base, { viewport: { width: 390, height: 800 } });
    await page.goto(base + '/' + chapterUrl('cardiac-muscle'), { waitUntil: 'load' });
    await page.locator('#theme-toggle').click();
    check(await page.locator('html').getAttribute('data-theme') === 'dark', 'theme toggle did not switch to dark');
    await page.locator('#mark-read').click();
    check((await page.locator('#mark-read').innerText()).includes('Reviewed'), 'mark as reviewed failed');
    await page.reload(); await page.waitForTimeout(80);
    check(await page.locator('html').getAttribute('data-theme') === 'dark', 'dark theme did not persist');
    check((await page.locator('#mark-read').innerText()).includes('Reviewed'), 'reviewed status did not persist');
    await openRoute(page, base, '#/physiology/cvs?view=topics');
    await page.goto(base + '/#/physiology/cvs?view=topics', { waitUntil: 'load' });
    check(await page.locator('.topic-card', { hasText: 'Cardiac Muscle Physiology' }).locator('.done-tag').count() === 1,
      'reviewed badge missing on topic card');
    await page.goto(base + '/' + chapterUrl('cardiac-muscle'), { waitUntil: 'load' });
    const term = page.locator('.glossary-trigger').first();
    check(await term.count() === 1, 'glossary term missing in Cardiac Muscle');
    await term.click();
    check(await term.getAttribute('aria-expanded') === 'true', 'glossary term not expanded');
    check(await page.locator('#dom-glossary-popup').isVisible(), 'glossary popup not shown');
    await page.keyboard.press('Escape');
    check(await page.locator('#dom-glossary-popup').isHidden(), 'Escape did not dismiss glossary');
    check(page.pageErrors.length === 0, `theme/glossary: page errors ${page.pageErrors.join('; ')}`);
    await page.context().close();
  }

  // ---------- 7. Media: audio, video, animation, image viewer ----------
  section('Optional media and figure viewer');
  {
    const page = await newPage(browser, base, { viewport: { width: 390, height: 800 } });
    await page.goto(base + '/' + chapterUrl('heart-sounds'), { waitUntil: 'load' });
    const listen = page.locator('button[data-media-action="play-audio"]');
    check(await listen.count() === 1, 'heart-sound button missing');
    check(await page.locator('.article-text .media-resource.audio-resource').count() === 1, 'heart-sound panel is outside the article');
    await listen.click();
    check(await page.locator('audio').count() === 1, 'audio element missing');
    check((await page.locator('audio source[type="audio/ogg"]').getAttribute('src') || '').includes('HROgg_Louder.ogg'), 'not using amplified recording');
    await page.locator('.audio-speed-control select').selectOption('0.85');
    check(await page.locator('audio').evaluate(a => a.playbackRate) === 0.85, 'playback speed not applied');
    await page.locator('button[data-media-action="stop-audio"]').click();
    check(await page.locator('audio').count() === 0, 'closing audio did not remove the player');

    await page.goto(base + '/' + chapterUrl('cardiac-cycle'), { waitUntil: 'load' });
    check(await page.locator('iframe').count() === 0, 'video iframe loaded before being requested');
    await page.locator('button[data-media-action="play-video"]').click();
    check((await page.locator('iframe').getAttribute('src') || '').startsWith('https://www.youtube-nocookie.com/embed/'), 'video embed not created');
    check(await page.locator('.video-viewer').count() === 1, 'on a phone the video should open in its own window');
    await page.keyboard.press('Escape');
    check(await page.locator('iframe').count() === 0, 'closing video did not remove the embed');
    // Wider screens keep the video in the page.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator('button[data-media-action="play-video"]').click();
    check(await page.locator('.video-viewer').count() === 0 && await page.locator('.media-stage iframe').count() === 1, 'desktop video should play in the page');
    await page.locator('button[data-media-action="stop-video"]').click();
    check(await page.locator('iframe').count() === 0, 'closing the in-page video did not remove the embed');
    await page.setViewportSize({ width: 390, height: 800 });
    await page.locator('button[data-media-action="play-animation"]').click();
    check(await page.locator('.animation-resource .media-stage img').count() === 1, 'animation did not start');
    await page.locator('button[data-media-action="stop-animation"]').click();
    check(await page.locator('.animation-resource .media-stage img').count() === 0, 'animation did not stop');

    await page.goto(base + '/' + chapterUrl('cardiac-muscle'), { waitUntil: 'load' });
    await page.locator('button.figure-zoom').first().click();
    check(await page.locator('dialog.figure-viewer').evaluate(d => d.open), 'image viewer did not open');
    check(!!(await page.locator('dialog.figure-viewer img').getAttribute('src')), 'image viewer has no image');
    await page.keyboard.press('Escape');
    check(!(await page.locator('dialog.figure-viewer').evaluate(d => d.open)), 'Escape did not close image viewer');
    check(await page.locator('.figure-credit a').count() > 0, 'figure credit links lost');
    check(page.pageErrors.length === 0, `media: page errors ${page.pageErrors.join('; ')}`);
    await page.context().close();

    const calm = await newPage(browser, base, { viewport: { width: 390, height: 800 }, reducedMotion: 'reduce' });
    await calm.goto(base + '/' + chapterUrl('cardiac-cycle'), { waitUntil: 'load' });
    await calm.locator('button[data-media-action="play-animation"]').click();
    check(await calm.locator('.animation-resource .media-stage img').count() === 0, 'animation played despite reduced-motion preference');
    await calm.context().close();
  }

  // ---------- 7b. Chapter 4 teaching widgets, answer feedback, tooltip cards and section links ----------
  section('Cardiac Cycle widgets, answer feedback, tooltip cards and section deep links');
  {
    const page = await newPage(browser, base, { viewport: { width: 390, height: 860 } });
    await page.goto(base + '/' + chapterUrl('cardiac-cycle'), { waitUntil: 'load' });
    await page.waitForTimeout(80);
    const widgets = await page.$$eval('.teaching-widget', els => els.map(e => e.dataset.ready === '1' && !e.classList.contains('tw-failed') && !!e.querySelector('svg, input, button')));
    check(widgets.length === 7 && widgets.every(Boolean), `cardiac-cycle: ${widgets.filter(Boolean).length}/7 teaching widgets rendered (S2 splitting lives in Heart Sounds)`);
    await page.locator('[data-widget="wiggers"] .tw-dot').nth(4).click();
    check((await page.locator('[data-widget="wiggers"] .tw-step-title').innerText()).startsWith('Step 5'), 'Wiggers stepper did not reach step 5');
    const slider = page.locator('[data-widget="hr-slider"] input');
    await slider.evaluate(el => { el.value = '150'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    check((await page.locator('[data-widget="hr-slider"] output').innerText()).includes('0.40 s (400 ms)'), 'heart-rate slider: 150 beats/min should give 0.40 s');
    check(await page.locator('details.mcq-answer summary').first().isHidden(), 'multiple-choice explanations should not have a reveal button');
    await page.locator('.check-launch').first().click(); await page.waitForTimeout(260);
    const firstQuestion = page.locator('.check-sheet details.mcq-answer').first().locator('xpath=preceding-sibling::p[1]');
    await firstQuestion.locator('button.mcq-option[data-option="A"]').click();
    check(/best answer is D/.test(await firstQuestion.locator('.mcq-feedback').innerText()), 'wrong answer did not show the correct key');
    check(await page.locator('.check-sheet details.mcq-answer').first().evaluate(d => d.open), 'answer explanation did not open after answering');
    await page.locator('.check-sheet .sheet-close').click(); await page.waitForTimeout(260);
    await page.locator('.glossary-trigger[data-glossary="av-node"]').first().click();
    check(await page.locator('#dom-glossary-popup .gl-confuse').count() === 1, "tooltip card lacks its Don't confuse line");
    await page.locator('#dom-glossary-popup .gl-learn').click();
    await page.waitForTimeout(200);
    const landed = await page.evaluate(() => ({ hash: location.hash, top: document.getElementById('5-why-does-the-av-node-delay-electrical-conduction')?.getBoundingClientRect().top }));
    check(landed.hash.includes('cardiac-conduction') && Math.abs(landed.top ?? 999) < 160, `"Learn it fully" did not open Cardiac Conduction §5 (${JSON.stringify(landed)})`);
    const ids = await page.evaluate(() => Object.fromEntries(window.DOMINANCE_TOPICS.map(t => [t.slug, t.sections.map(s => s.id)])));
    const badLinks = await page.evaluate(ids => Object.entries(window.DOM_GLOSSARY).filter(([, v]) => v[3]).filter(([, v]) => {
      const m = v[3].match(/physiology\/[a-z-]+\/([a-z0-9-]+)\?section=(.+)$/); return !m || !(ids[m[1]] || []).includes(m[2]); }).map(([k]) => k), ids);
    check(badLinks.length === 0, `tooltip links to missing sections: ${badLinks.join(', ')}`);
    const unlinked = await page.evaluate(() => Object.entries(window.DOM_GLOSSARY).filter(([, v]) => !v[3]).map(([k]) => k));
    check(unlinked.length === 0, `tooltips without a "Learn it fully" section: ${unlinked.join(', ')}`);
    check(page.pageErrors.length === 0, `cardiac-cycle widgets: page errors ${page.pageErrors.join('; ')}`);
    await page.context().close();
  }

  section('Heart Sounds widgets, recordings, murmur predictor and source notes');
  {
    const page = await newPage(browser, base, { viewport: { width: 390, height: 860 } });
    await page.goto(base + '/' + chapterUrl('heart-sounds'), { waitUntil: 'load' });
    await page.waitForTimeout(150);
    const widgets = await page.$$eval('.article-text .teaching-widget', els => els.map(e => ({ w: e.dataset.widget, ok: e.dataset.ready === '1' && !e.classList.contains('tw-failed') && !!e.querySelector('svg, button') })));
    check(widgets.length === 8 && widgets.every(w => w.ok), `heart-sound widgets did not all render: ${JSON.stringify(widgets)}`);
    check(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 2, 'Heart Sounds page scrolls sideways at 390 px');
    check(await page.locator('details.mcq-answer').count() === 14, 'Heart Sounds should have 14 answer-feedback questions');
    const notes = page.locator('aside.source-note');
    check(await notes.count() === 3 && await notes.first().locator('.source-note-body').isHidden(), 'source notes should start collapsed');
    await notes.first().locator('.source-note-toggle').click();
    check(await notes.first().locator('.source-note-body').isVisible(), 'source note did not open');
    const pr = page.locator('[data-widget="murmur-predictor"]');
    await pr.locator('[data-valve="mitral"]').click(); await pr.locator('[data-fault="stenosis"]').click(); await pr.locator('.snd-all').click();
    check((await pr.locator('.snd-steps').innerText()).includes('diastolic murmur'), 'predictor: mitral stenosis should be diastolic');
    await pr.locator('[data-fault="regurgitation"]').click(); await pr.locator('.snd-all').click();
    check((await pr.locator('.snd-steps').innerText()).includes('systolic murmur'), 'predictor: mitral regurgitation should be systolic');
    check(await pr.locator('.snd-example .snd-play').count() === 1, 'predictor example recording button missing');
    await page.locator('[data-widget="filling-sounds"] .snd-play[data-clip="s3"]').click();
    check(await page.locator('audio').count() === 0, 'recordings should not add audio elements to the page');
    await page.locator('.snd-mode-btn[data-mode="phone"]').first().click();
    check(await page.locator('.snd-mode-btn[data-mode="phone"][aria-pressed="true"]').count() === await page.locator('.snd-mode-btn[data-mode="phone"]').count(), 'phone-speaker toggle not synced');
    const missing = await page.evaluate(async () => { const out = []; for (const n of ['normal-apex', 'normal-base', 'split-s2', 's3', 's4', 'aortic-stenosis', 'aortic-regurgitation', 'mitral-regurgitation', 'mitral-stenosis', 'pulmonary-stenosis']) for (const v of ['', '-phone']) if (!(await fetch('assets/chapter05/audio/' + n + v + '.mp3', { method: 'HEAD' })).ok) out.push(n + v); return out; });
    check(missing.length === 0, `missing heart-sound clips: ${missing.join(', ')}`);
    const ids = await page.evaluate(() => Object.fromEntries(window.DOMINANCE_TOPICS.map(t => [t.slug, t.sections.map(s => s.id)])));
    const bad = await page.evaluate(ids => [...document.querySelectorAll('.article-text a[href^="#/physiology/cvs/"]')].map(a => a.getAttribute('href')).filter(h => {
      const m = h.match(/cvs\/([a-z0-9-]+)(?:\?section=(.+))?$/); return !m || !ids[m[1]] || (m[2] && !ids[m[1]].includes(m[2])); }), ids);
    check(bad.length === 0, `Heart Sounds links to missing sections: ${bad.join(', ')}`);
    check(page.pageErrors.length === 0, `heart-sounds widgets: page errors ${page.pageErrors.join('; ')}`);
    await page.context().close();
  }

  // ---------- 8. Browser storage blocked or corrupted ----------
  section('Works when browser storage is blocked or corrupted');
  {
    const blocked = await newPage(browser, base, {
      viewport: { width: 390, height: 800 },
      initScript: () => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } }),
    });
    for (const hash of ['#/', '#/physiology/cvs', '#/physiology/cvs?view=topics', chapterUrl('cardiac-cycle'), '#/physiology/cvs/lecture/circulation-1']) {
      await blocked.goto(base + '/' + hash, { waitUntil: 'load' });
      await blocked.waitForTimeout(60);
      check(await blocked.locator('#main h1').count() >= 1, `storage blocked: ${hash} rendered nothing`);
    }
    await blocked.goto(base + '/' + chapterUrl('cardiac-cycle'), { waitUntil: 'load' });
    await blocked.locator('#mark-read').click();
    await blocked.locator('#theme-toggle').click();
    await openReader(blocked);
    await blocked.locator('button[data-reader-font="serif"]').click();
    check(await blocked.locator('html').getAttribute('data-theme') === 'dark', 'storage blocked: theme toggle failed');
    check(blocked.pageErrors.length === 0, `storage blocked: page errors ${blocked.pageErrors.join('; ')}`);
    await blocked.context().close();

    const corrupt = await newPage(browser, base, {
      viewport: { width: 390, height: 800 },
      initScript: () => { try { localStorage.setItem('dom-completed', '{not json'); localStorage.setItem('dom-theme', 'purple'); } catch {} },
    });
    await corrupt.goto(base + '/' + chapterUrl('cardiac-cycle'), { waitUntil: 'load' });
    check(await corrupt.locator('.article-sheet > h1').innerText() === 'The Cardiac Cycle', 'corrupted storage: chapter did not render');
    check(await corrupt.locator('html').getAttribute('data-theme') === 'light', 'corrupted storage: invalid theme applied');
    check(corrupt.pageErrors.length === 0, `corrupted storage: page errors ${corrupt.pageErrors.join('; ')}`);
    await corrupt.context().close();
  }

  // ---------- 12. Offline reading ----------
  // ---------- Feedback and anonymous usage ----------
  section('Feedback: clear? votes, problem reports, anonymous reading events');
  {
    for (const width of [390, 1280]) {
      const page = await newPage(browser, base, { viewport: { width, height: 860 } });
      const sent = [];
      let status = 204;
      await page.route('**/api/collect', async route => {
        const body = JSON.parse(route.request().postData() || '{}');
        sent.push(...(body.events || []));
        await route.fulfill({ status });
      });
      await openRoute(page, base, chapterUrl('reflexes'));
      check(await answerFirstCheck(page), `feedback @${width}: answering failed`);
      await page.locator('.article-text .glossary-trigger').first().click();
      await page.keyboard.press('Escape');
      // Clear? → Not really → a short form that names the section
      await page.locator('.article-end').scrollIntoViewIfNeeded();
      await page.locator('.cf-btn[data-vote="down"]').click();
      check(await page.locator('dialog.fb-dialog[open]').count() === 1, `feedback @${width}: "Not really" did not open the form`);
      check(await page.locator('#fb-where option').count() === 9, `feedback @${width}: the form should list the whole chapter and its 8 sections`);
      await page.locator('#fb-text').fill('The Cushing reflex section lost me at step 3.');
      await page.locator('.fb-send').click();
      await page.waitForTimeout(200);
      check(/Thank you/.test(await page.locator('dialog.fb-dialog').innerText()), `feedback @${width}: no thank-you after sending`);
      await page.locator('.fb-ok').click();
      check(/glad it helped|Thanks for saying so/.test(await page.locator('.chapter-feedback').innerText()), `feedback @${width}: vote not acknowledged`);
      // Reload: the vote is remembered; leaving the page sends the queued reading events.
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
      await page.waitForTimeout(300);
      const types = new Set(sent.map(e => e.t));
      for (const t of ['view', 'answer', 'tip', 'vote', 'note']) check(types.has(t), `feedback @${width}: no "${t}" event was sent (${[...types].join(', ')})`);
      const answer = sent.find(e => e.t === 'answer');
      check(answer && /^reflexes:[0-9a-f]{8}$/.test(answer.q) && /^[A-D]$/.test(answer.o), `feedback @${width}: answer event lacks a question id and option`);
      const note = sent.find(e => e.t === 'note');
      check(note && note.k === 'unclear' && note.c === 'reflexes' && note.x.includes('Cushing'), `feedback @${width}: note not sent correctly`);
      check(!JSON.stringify(sent).match(/@|name/i), `feedback @${width}: events should carry nothing personal`);
      // Report a problem with a set of questions
      await openRoute(page, base, chapterUrl('reflexes'));
      await page.locator('.check-launch').first().click();
      await page.waitForTimeout(260);
      const scope = '.check-sheet';
      await page.locator(`${scope} .check-report`).first().click();
      check(await page.locator('#fb-where option').count() === 4, `feedback @${width}: question report should offer "in general" + 3 questions`);
      // Before the database is connected the form says so instead of pretending.
      status = 503;
      await page.locator('#fb-text').fill('Question 2 option C looks right too.');
      await page.locator('.fb-send').click();
      await page.waitForTimeout(200);
      check(/isn’t switched on yet/.test(await page.locator('dialog.fb-dialog').innerText()), `feedback @${width}: an unconnected database should be reported honestly`);
      await page.locator('.fb-ok').click();
      check(page.pageErrors.length === 0, `feedback @${width}: page errors ${page.pageErrors.join('; ')}`);
      await page.context().close();
    }
    // Browsers that ask not to be tracked send no reading events.
    const quiet = await newPage(browser, base, { viewport: { width: 1280, height: 860 }, initScript: () => Object.defineProperty(navigator, 'globalPrivacyControl', { value: true }) });
    const quietSent = [];
    await quiet.route('**/api/collect', async route => { quietSent.push(...(JSON.parse(route.request().postData() || '{}').events || [])); await route.fulfill({ status: 204 }); });
    await openRoute(quiet, base, chapterUrl('reflexes'));
    await answerFirstCheck(quiet);
    await quiet.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await quiet.waitForTimeout(300);
    check(quietSent.length === 0, `Global Privacy Control: ${quietSent.length} reading events were sent`);
    await quiet.context().close();
    console.log('  feedback checked at 390 and 1280 px');
  }

  // ---------- Lecture tests ----------
  section('Lecture tests: mark as you go, submit at the end, review, retry, resume');
  {
    const page = await newPage(browser, base, { viewport: { width: 390, height: 860 } });
    const answers = [];
    await page.route('**/api/collect', async route => { answers.push(...(JSON.parse(route.request().postData() || '{}').events || []).filter(e => e.t === 'answer')); await route.fulfill({ status: 204 }); });
    await openRoute(page, base, '#/physiology/cvs/lecture/circulation-2');
    check(await page.locator('.test-card').count() === 1, 'lecture page has no test card');
    await page.locator('.test-card').click();
    await page.waitForSelector('.lt-start');
    check(/60 questions/.test(await page.locator('.lt-lede').innerText()), 'test intro should say 60 questions');
    // Mark as you go
    await page.locator('.lt-start').click();
    check(await page.locator('.lt-next').isDisabled(), 'mark-as-you-go: Next should wait for an answer');
    const stem1 = await page.locator('.lt-stem').innerText();
    await page.locator('.lt-option').first().click();
    check(await page.locator('.lt-verdict').count() === 1, 'mark-as-you-go: no verdict after answering');
    check(await page.locator('.lt-option.is-correct').count() === 1, 'mark-as-you-go: correct option not shown');
    check(await page.locator('.lt-why-not').count() === 3, 'mark-as-you-go: each wrong option should explain itself');
    check(await page.locator('.lt-option:disabled').count() === 4, 'mark-as-you-go: answer should lock');
    await page.locator('.lt-next').click();
    check((await page.locator('.lt-stem').innerText()) !== stem1 && /2 \/ 60/.test(await page.locator('.lt-count').innerText()), 'Next did not move on');
    // Leave and resume
    await page.locator('.lt-exit').click();
    await page.waitForTimeout(200);
    await openRoute(page, base, '#/physiology/cvs/lecture/circulation-2/test');
    await page.waitForSelector('.lt-resume');
    check(/question 2 of 60/.test(await page.locator('.lt-resume').innerText()), 'resume should offer question 2 of 60');
    // Submit at the end, Quick 20
    await page.locator('input[name="mode"][value="exam"]').check();
    await page.locator('input[name="size"][value="quick"]').check();
    await page.locator('.lt-start').click();
    check(/1 \/ 20/.test(await page.locator('.lt-count').innerText()), 'Quick 20 should have 20 questions');
    await page.locator('.lt-option').nth(2).click();
    check(await page.locator('.lt-verdict').count() === 0 && await page.locator('.lt-option.is-chosen').count() === 1, 'exam mode should not mark answers');
    await page.locator('.lt-option').nth(1).click();
    check(await page.locator('.lt-option.is-chosen').count() === 1, 'exam mode should allow changing an answer');
    await page.locator('.lt-grid-btn').click();
    await page.locator('.lt-jump[data-to="19"]').click();
    await page.locator('.lt-option').first().click();
    await page.locator('.lt-finish').click();
    check(/haven’t answered 18 questions/.test(await page.locator('.lt-confirm').innerText()), 'exam mode should warn about unanswered questions');
    await page.locator('.lt-submit-anyway').click();
    await page.waitForSelector('.lt-pct');
    check(await page.locator('.lt-item').count() === 20 && await page.locator('.lt-unanswered').count() === 18, 'review should list all 20 with 18 unanswered');
    const missed = Number((await page.locator('.lt-retry').innerText()).match(/\d+/)[0]);
    check(missed >= 18, 'retry should include the unanswered questions');
    if (missed < 20) {   // the filter only appears when some were right
      await page.locator('[data-only="1"]').click();
      check(await page.locator('.lt-item').count() === missed, 'Missed filter should show only missed questions');
    }
    await page.locator('.lt-retry').click();
    check(new RegExp('1 / ' + missed).test(await page.locator('.lt-count').innerText()), 'retry should start with the missed questions');
    // Best score shows on the lecture page; answers are recorded with stable ids
    await openRoute(page, base, '#/physiology/cvs/lecture/circulation-2');
    check(/your best \d+%/.test(await page.locator('.test-card').innerText()), 'best score not shown on the lecture card');
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForTimeout(300);
    check(answers.length >= 3 && answers.every(a => /^lt-circulation-2:[0-9a-f]{8}$/.test(a.q) && /^[A-D]$/.test(a.o)), `test answers not recorded correctly (${answers.length})`);
    // The last chapter of the lecture invites the student to the test; Lecture 5 shares Circulation 3's (none yet)
    await openRoute(page, base, chapterUrl('reflexes'));
    check(await page.locator('.article-end .test-card[href$="circulation-2/test"]').count() === 1, 'Reflexes should end with the Circulation 2 test card');
    await openRoute(page, base, chapterUrl('local-regulation'));
    check(await page.locator('.article-end .test-card').count() === 0, 'only the last chapter of a lecture should show the test card');
    check(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 2, 'lecture test overflows at 390 px');
    check(page.pageErrors.length === 0, `lecture test: page errors ${page.pageErrors.join('; ')}`);
    await page.context().close();
    console.log('  Circulation 2 test checked in both modes');
  }

  // ---------- Lecture 7 ECG test ----------
  section('Lecture 7 ECG test: 47 questions on phone and desktop');
  {
    for (const width of [390, 1280]) {
      const page = await newPage(browser, base, { viewport: { width, height: 860 } });
      await openRoute(page, base, '#/physiology/cvs/lecture/lecture-7');
      check(await page.locator('.test-card').count() === 1, `ECG @${width}: lecture test card missing`);
      await openRoute(page, base, '#/physiology/cvs/lecture/lecture-7/test');
      await page.waitForSelector('.lt-start');
      check(/47 questions/.test(await page.locator('.lt-lede').innerText()), `ECG @${width}: incorrect question count`);
      await page.locator('.lt-start').click();
      check(await page.locator('.lt-option').count() === 4, `ECG @${width}: expected four options`);
      await page.locator('.lt-option').first().click();
      check(await page.locator('.lt-why-not').count() === 3, `ECG @${width}: missing distractor explanations`);
      check(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 2, `ECG @${width}: horizontal overflow`);
      check(page.pageErrors.length === 0, `ECG @${width}: page errors ${page.pageErrors.join('; ')}`);
      await page.context().close();
    }
    console.log('  Lecture 7 ECG test checked at 390 and 1280 px');
  }

  // ---------- Homeostasis lecture test ----------
  section('Homeostasis lecture test: 62 questions on phone and desktop');
  {
    for (const width of [390, 1280]) {
      const page = await newPage(browser, base, { viewport: { width, height: 860 } });
      await openRoute(page, base, '#/physiology/cvs/lecture/circulation-3');
      check(await page.locator('.test-card').count() === 1, `Homeostasis @${width}: test card missing`);
      await openRoute(page, base, '#/physiology/cvs/lecture/circulation-3/test');
      await page.waitForSelector('.lt-start');
      check(/62 questions/.test(await page.locator('.lt-lede').innerText()), `Homeostasis @${width}: incorrect question count`);
      await page.locator('.lt-start').click();
      check(await page.locator('.lt-option').count() === 4, `Homeostasis @${width}: expected four answer options`);
      await page.locator('.lt-option').first().click();
      check(await page.locator('.lt-why-not').count() === 3, `Homeostasis @${width}: missing distractor explanations`);
      check(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 2, `Homeostasis @${width}: horizontal overflow`);
      check(page.pageErrors.length === 0, `Homeostasis @${width}: page errors ${page.pageErrors.join('; ')}`);
      await page.context().close();
    }
    console.log('  Homeostasis test checked at 390 and 1280 px');
  }

  // ---------- Lecture test check: lecture-6 ----------
  section('Regional lecture test: 62 questions, answers and mobile layout');
  {
    for (const width of [390, 1280]) {
      const page = await newPage(browser, base, { viewport: { width, height: 860 } });
      await openRoute(page, base, '#/physiology/cvs/lecture/lecture-6');
      check(await page.locator('.test-card').count() === 1, 'lecture-6: lecture test card missing');
      await openRoute(page, base, '#/physiology/cvs/lecture/lecture-6/test');
      await page.waitForSelector('.lt-start');
      check(/62 questions/.test(await page.locator('.lt-lede').innerText()), 'lecture-6: incorrect test length');
      await page.locator('.lt-start').click();
      check(await page.locator('.lt-option').count() === 4, 'lecture-6: MCQ options missing');
      await page.locator('.lt-option').first().click();
      check(await page.locator('.lt-why-not').count() === 3, 'lecture-6: distractor explanations missing');
      check(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 2, 'lecture-6: horizontal overflow');
      check(page.pageErrors.length === 0, 'lecture-6: browser errors');
      await page.context().close();
    }
  }

  // ---------- Lecture test check: circulation-1 ----------
  section('Circulation 1 lecture test: 97 questions, answers and mobile layout');
  {
    for (const width of [390, 1280]) {
      const page = await newPage(browser, base, { viewport: { width, height: 860 } });
      await openRoute(page, base, '#/physiology/cvs/lecture/circulation-1');
      check(await page.locator('.test-card').count() === 1, 'circulation-1: lecture test card missing');
      await openRoute(page, base, '#/physiology/cvs/lecture/circulation-1/test');
      await page.waitForSelector('.lt-start');
      check(/97 questions/.test(await page.locator('.lt-lede').innerText()), 'circulation-1: incorrect test length');
      await page.locator('.lt-start').click();
      check(await page.locator('.lt-option').count() === 4, 'circulation-1: MCQ options missing');
      await page.locator('.lt-option').first().click();
      check(await page.locator('.lt-why-not').count() === 3, 'circulation-1: distractor explanations missing');
      check(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 2, 'circulation-1: horizontal overflow');
      check(page.pageErrors.length === 0, 'circulation-1: browser errors');
      await page.context().close();
    }
  }

  // ---------- Practice questions ----------
  section('Practice questions hub, and no trace of the retired last-minute mode');
  {
    for (const width of [390,1280]) {
      const page=await newPage(browser,base,{viewport:{width,height:860}});
      await page.addInitScript(()=>{try{if(!sessionStorage.getItem('seeded')){localStorage.setItem('dom-lamla-mastery-v1','{}');localStorage.setItem('dom-test-keep','1');sessionStorage.setItem('seeded','1')}}catch{}});
      for (const route of ['#/','#/physiology/cvs']) {
        await openRoute(page,base,route);
        check(await page.locator('.study-card[href="#/practice"]').count()===1,`${route}: Practice card missing`);
        check(await page.locator('a[href^="#/lamla"]').count()===0,`${route}: link to the retired last-minute mode`);
        check(!/LAMLA/i.test(await page.locator('body').innerText()),`${route}: LAMLA still mentioned`);
      }
      check(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('dom-lamla-')))===false,'Old last-minute-mode records were not cleared');
      check(await page.evaluate(()=>localStorage.getItem('dom-test-keep'))==='1','Clearing old records touched other saved progress');
      await openRoute(page,base,'#/practice');
      await page.waitForSelector('.study-item[href*="/test"]');
      check(await page.locator('.study-item[href*="/test"]').count()===5,'Practice hub missing lecture tests');
      await page.locator('.study-item[href*="/test"]').first().click();
      await page.waitForSelector('.lt-start');
      check(await page.locator('.lt-start').count()===1,'Practice hub link did not open a lecture test');
      await openRoute(page,base,'#/lamla');
      check(await page.locator('.hhero').count()===1,'An old last-minute-mode link should land on the home page');
      check(await page.evaluate(()=>[...document.scripts].every(x=>!/lamla|study-ui/.test(x.src))),'A retired last-minute-mode script was loaded');
      check(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)<=2,'Practice layout overflow');
      check(page.pageErrors.length===0,'Practice page errors');
      await page.context().close();
    }
  }

    section('Offline reading: opened chapters, Save all chapters, error with retry');
  {
    const page = await newPage(browser, base, { ...devices['Pixel 7'] });
    const ctx = page.context();
    await page.goto(base + '/#/physiology/cvs', { waitUntil: 'load' });
    const controlled = await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 8000 }).then(() => true, () => false);
    if (check(controlled, 'offline: service worker did not take control')) {
      await openRoute(page, base, chapterUrl('shock'));
      await ctx.setOffline(true);
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => document.getElementById('main')?.dataset.route, null, { timeout: 5000 }).catch(() => {});
      check(await page.locator('.article-sheet:not(.is-skeleton) > h1').count() === 1, 'offline: an opened chapter did not reopen without a connection');
      // Just after an update only the previous version of a chapter is on the device: it opens, and is replaced once online.
      const age = () => page.evaluate(async () => { const c = await caches.open('dom-content'), now = new URL(window.DOM_BUNDLE.chapters.shock, location.href).href, hit = await c.match(now); if (!hit) return; await c.put(now.replace(/\.[0-9a-f]+\.js$/, '.0123456789.js'), hit); await c.delete(now); });
      const kept = () => page.evaluate(async () => (await (await caches.open('dom-content')).keys()).map(r => r.url).filter(u => /\/shock\./.test(u)));
      await age(); await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(500);
      check(await page.locator('.article-sheet:not(.is-skeleton) > h1').count() === 1, 'offline: after an update, a chapter saved in its previous version did not open');
      await openRoute(page, base, chapterUrl('fetal'));
      check(await page.locator('#retry-load').count() === 1, 'offline: an unsaved chapter did not show the retry message');
      await ctx.setOffline(false);
      await openRoute(page, base, '#/physiology/cvs');
      await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(5000);
      check((await kept()).length === 1 && !(await kept())[0].includes('0123456789'), 'offline: the saved chapter was not brought up to date once online');
      await page.locator('.offline-save').click();
      const saved = await page.waitForFunction(() => /All chapters saved/.test(document.getElementById('offline-card')?.textContent || ''), null, { timeout: 20000 }).then(() => true, () => false);
      check(saved, 'offline: Save all chapters did not finish');
      await ctx.setOffline(true);
      for (const slug of ['fetal', 'heart-sounds', 'reflexes']) {
        await openRoute(page, base, chapterUrl(slug));
        check(await page.locator('.article-sheet:not(.is-skeleton) > h1').count() === 1, `offline: saved chapter ${slug} did not open`);
      }
      check(await page.locator('[data-widget="reflex-tracer"][data-ready]').count() === 1, 'offline: interactive did not work offline');
      await openRoute(page,base,'#/practice');
      await page.waitForSelector('.study-item',{timeout:10000});
      check(await page.locator('.study-item').count()===5,'offline: Practice hub failed to open');
      await page.locator('.study-item[href*="circulation-2"]').click();
      await page.waitForSelector('.lt-start',{timeout:12000});
      check(await page.locator('.lt-start').count()===1,'offline: a saved lecture test did not open');
      await ctx.setOffline(false);
    }
    check(page.pageErrors.length === 0, `offline: page errors ${page.pageErrors.join('; ')}`);
    await ctx.close();
  }

  // ---------- Deep Dives ----------
  section('Respiratory preview: subject page, Deep Dives with the Syllabus label, recall-first questions');
  {
    const page = await newPage(browser, base, { viewport: { width: 1280, height: 860 } });
    await openRoute(page, base, '#/');
    check(await page.locator('a[href="#/physiology/respiratory"]').count() >= 1, 'home page does not link to Respiratory');
    await openRoute(page, base, '#/physiology/respiratory?view=topics');
    check(await page.locator('.subject-overview .so-step').count() === 5, 'Respiratory overview should show 5 linked steps');
    check(await page.locator('.topic-card[href*="resp-mechanics"]').count() === 1, 'Chapter 1 card missing');
    check(await page.locator('.topic-planned').count() === 15, 'planned chapters should show as in preparation');
    check(await page.locator('.topic-planned a, a.topic-planned').count() === 0, 'planned chapters must not link anywhere');
    await openRoute(page, base, chapterUrl('resp-mechanics'));
    const depth = () => page.evaluate(() => document.documentElement.dataset.depth);
    const visible = sel => page.locator(sel).evaluateAll(els => els.filter(e => e.getClientRects().length).length);
    check(await depth() === 'core', `a new student should start in Core Breakdown (got ${await depth()})`);
    check(await page.locator('.explorable').count() === 7 && await visible('.deep-body') === 0, 'Deep Dives should all be on the page, closed');
    check(await visible('.syllabus-tag') === 4 && await visible('.deep-note') === 4, 'the Syllabus label and its note should show on closed Deep Dives');
    check(await visible('.toc a.is-deep') === 2, 'contents should list the two Deep Dive sections');
    const explore = page.locator('.explorable .explore-toggle').first();
    await explore.click();
    check(await page.locator('.explorable .deep-body').first().isVisible() && await explore.getAttribute('aria-expanded') === 'true', 'a Deep Dive did not open');
    check(await depth() === 'core' && await visible('.deep-body') === 1, 'opening one Deep Dive should not open the others');
    await page.reload(); await drawn(page);
    check(await visible('.deep-body') === 1, 'a Deep Dive opened by hand was not remembered');
    // Opening them all keeps the reading position.
    const anchor = page.locator('#inspiration-step-by-step');
    await anchor.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
    const before = await anchor.evaluate(el => el.getBoundingClientRect().top);
    await tap(page, '.reader-toggle'); await tap(page, '[data-reader-deep="deep"]'); await page.keyboard.press('Escape');
    check(await depth() === 'deep' && await page.locator('.explorable.is-open').count() === 7, 'Start open did not open every Deep Dive');
    const after = await anchor.evaluate(el => el.getBoundingClientRect().top);
    check(Math.abs(after - before) < 4, `opening the Deep Dives lost the reading position (${before} → ${after})`);
    check(/10 questions and 3 more in the Deep Dive/.test(await page.locator('.check-launch .cl-sub').first().innerText()), 'question count should name the Deep Dive questions');
    await page.locator('.explore-toggle').first().click();
    await page.reload(); await page.waitForTimeout(150);
    check(await depth() === 'deep' && await page.locator('.explorable.is-open').count() === 6, 'the preference, or the one Deep Dive closed by hand, was not remembered');
    await openRoute(page, base, '#/physiology/respiratory?view=topics');
    await page.fill('#search', 'transpulmonary');
    await page.waitForFunction(() => window.DOM_SEARCH, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(30);
    check((await page.locator('.topic-card h3').allTextContents()).some(x => /How We Breathe/.test(x)), 'Respiratory search cannot find Chapter 1');
    await openRoute(page, base, chapterUrl('resp-mechanics'));
    await choose(page, '[data-reader-deep="core"]');
    check(await visible('.deep-body') === 0, 'Start closed did not close the Deep Dives');
    // Links into a Deep Dive open it.
    await openRoute(page, base, chapterUrl('resp-mechanics') + '?section=breathing-as-a-pump-for-the-heart');
    check(await page.locator('#breathing-as-a-pump-for-the-heart').evaluate(e => Math.abs(e.getBoundingClientRect().top - 76) < 8), 'a link to a Deep Dive section did not reach it');
    await openRoute(page, base, chapterUrl('resp-mechanics') + '?depth=deep');
    check(await depth() === 'deep', '?depth=deep did not open the Deep Dives');
    await choose(page, '[data-reader-deep="core"]');
    // Recall first.
    await page.locator('.check-launch').first().click(); await page.waitForTimeout(260);
    const recall = page.locator('.check-sheet p[data-recall]').first();
    check(!(await recall.locator('button.mcq-option').first().isVisible()), 'recall-first question shows its options before the student tries');
    await recall.locator('.recall-reveal').click();
    check(await recall.locator('button.mcq-option').first().isVisible(), 'Show options did not reveal the options');
    await page.locator('.check-sheet .sheet-close').click(); await page.waitForTimeout(200);
    // Breathing-cycle widget and pneumothorax option.
    const w = page.locator('[data-widget="breathing-cycle"]');
    check(await w.getAttribute('data-ready') === '1', 'breathing-cycle widget did not render');
    await w.locator('.br-next').click(); await w.locator('.br-next').click();
    check(/End of inspiration/.test(await w.locator('.tw-step-title').innerText()), 'breathing-cycle step 3 should be end of inspiration');
    check(/−6/.test(await w.locator('.br-bars').textContent()), 'end of inspiration should show −6 mmHg');
    await w.locator('.br-pneumo').click();
    check(/Pneumothorax/.test(await w.locator('.tw-step-title').innerText()) && await w.locator('.br-next').isDisabled(), 'pneumothorax option failed');
    // A chapter without Deep Dives does not offer them.
    await openRoute(page, base, chapterUrl('cardiac-cycle'));
    await openReader(page);
    check(await page.locator('.rp-deep').isHidden(), 'chapters without Deep Dives should not offer to open them');
    check(page.pageErrors.length === 0, `learning modes: page errors ${page.pageErrors.join('; ')}`);
    await page.context().close();
  }

  await browser.close();
  server.close();
  console.log(`\n${passes} assertions passed, ${failures.length} failed.`);
  if (failures.length) {
    console.log('\nFAILURES:\n' + failures.map(f => '  ✗ ' + f).join('\n'));
    process.exit(1);
  }
  console.log('PASS browser regression suite');
})().catch(error => {
  console.error('\nSuite aborted:', error.message);
  if (failures.length) console.log('\nFAILURES before abort:\n' + failures.map(f => '  ✗ ' + f).join('\n'));
  process.exit(1);
});
