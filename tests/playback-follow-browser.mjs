// node --test tests/playback-follow-browser.mjs (optionally set CHROMIUM_EXECUTABLE_PATH)
import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';
import {createServer} from 'vite';

// A long page without per-row crop coordinates, and two ordinary non-overflowing measures.
const notes = Array.from({length: 8}, (_, i) => ({
  id: 'n' + i, degree: i % 4 + 1, octave: 0,
  annotation: {durationTicks: 24, measureEnd: i % 4 === 3},
}));
const src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="2400"/>');
const song = {
  id: 'follow', title: '跟随测试', key: 'C', octave: 4, bpm: 60, completed: true,
  meter: {beats: 4, beatUnit: 4},
  images: [{id: 'page', status: 'done', src, result: {rows: [
    {id: 'row', line: 0, sourceMapping: 'page', notes},
  ]}}],
};

let server, browser;
before(async () => {
  server = await createServer({server: {host: '127.0.0.1', port: 0}, logLevel: 'error'});
  await server.listen();
  browser = await chromium.launch({executablePath: process.env.CHROMIUM_EXECUTABLE_PATH});
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function openSong(t, fixture = song, viewport = {width: 1440, height: 900}) {
  const page = await browser.newPage({viewport});
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.route('**/api/library', route => route.fulfill({json: {revision: 1, songs: [fixture]}}));
  await page.route('**/api/practice', route => route.fulfill({json: {revision: 1, value: {activeId: fixture.id}}}));
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('.source-scroll img').evaluate(img => img.decode());
  return page;
}

test('首尾音符可见时，点击热区不应触发「回到当前音」', async t => {
  const page = await openSong(t);
  const measure = page.locator('.measure-scroll').first();
  assert.equal(await measure.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  for (const i of [0, 3]) {
    const note = measure.locator('.engraved-note').nth(i);
    await note.locator('.note-digit').click();
    assert.equal(await note.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.training-viewport .return-current').count(), 0);
  }
});

test('整页原谱在同页手动下翻后，从头播放要重新定位页首', async t => {
  const page = await openSong(t);
  const source = page.locator('.source-scroll');
  await page.getByRole('button', {name: '播放', exact: true}).click();
  await page.waitForFunction(() => window.__training.snapshot().hasPlayed);
  await source.hover();
  await page.mouse.wheel(0, 700);
  await page.waitForFunction(() => !window.__training.snapshot().following.source &&
    document.querySelector('.source-scroll').scrollTop > 500);
  // 暂停、继续不抢用户的视角，只有明确重播才重置。
  const manualTop = await source.evaluate(el => el.scrollTop);
  await page.getByRole('button', {name: '暂停', exact: true}).click();
  await page.getByRole('button', {name: '播放', exact: true}).click();
  await page.waitForFunction(() => window.__training.snapshot().hasPlayed);
  assert.equal(await source.evaluate(el => el.scrollTop), manualTop);
  assert.equal(await page.evaluate(() => window.__training.snapshot().following.source), false);
  await page.getByRole('button', {name: '从头播放'}).click();
  await page.waitForFunction(() => window.__training.snapshot().following.source &&
    document.querySelector('.source-scroll').scrollTop <= 1);
});

// An audition can span both a row boundary and the clipped portion of a wide measure.
function followFixture(rows, arcs = []) {
  return {...song, bpm: 180, music: {arcs}, images: [{...song.images[0], result: {rows:
    rows.map((notes, line) => ({
      id: 'row' + line, line, originalRow: line, notes,
      crop: {version: 2, space: 'image-normalized', x: 0.05, y: 0.04 + line * 0.58, width: 0.9, height: 0.06},
    })),
  }}]};
}

const tied = followFixture([[{
  id: 'start', degree: 3, accidental: '#', octave: 0,
  annotation: {durationTicks: 96, measureEnd: true, tieToNext: true},
}], Array.from({length: 32}, (_, i) => ({
  id: 't' + i, degree: 3, accidental: '#', octave: 0,
  annotation: {durationTicks: 6, measureEnd: i === 31, tieToNext: i < 31},
}))]);

async function currentVisible(page, side) {
  await page.waitForFunction(side => {
    const source = side === 'source';
    const el = document.querySelector(source ? '.source-highlight' : '.engraved-note[aria-pressed="true"] .note-ink');
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const view = el.closest(source ? '.source-scroll' : '.score-scroll').getBoundingClientRect();
    const clip = source ? view : el.closest('.measure-scroll').getBoundingClientRect();
    return rect.top >= view.top && rect.bottom <= view.bottom && rect.left >= clip.left && rect.right <= clip.right;
  }, side);
}

for (const manual of ['source', 'score']) {
  test('跨行延音试听只跟随未手动接管的一侧：' + manual, async t => {
    const page = await openSong(t, tied, {width: 920, height: 440});
    const other = manual === 'source' ? 'score' : 'source';
    const pane = page.locator('.' + manual + '-scroll');
    const wide = page.locator('.measure-scroll').last();
    assert.ok(await wide.evaluate(el => el.scrollWidth > 1.5 * el.clientWidth));
    await page.getByRole('button', {name: '试听当前音'}).click();
    await page.waitForFunction(() => window.__training.snapshot().hasPlayed);
    const box = await pane.boundingBox();
    await page.mouse.move(box.x + 5, box.y + 40);
    const before = await pane.evaluate(el => el.scrollTop);
    await page.mouse.wheel(0, 65);
    await page.waitForFunction(({manual, before}) =>
      !window.__training.snapshot().following[manual] &&
      document.querySelector('.' + manual + '-scroll').scrollTop > before, {manual, before});
    const manualTop = await pane.evaluate(el => el.scrollTop);
    await page.waitForFunction(() => window.__training.snapshot().cursor === 32);
    await currentVisible(page, other);
    assert.equal(await pane.evaluate(el => el.scrollTop), manualTop);
    assert.equal(await page.evaluate(side => window.__training.snapshot().following[side], other), true);
    await page.locator('.' + (manual === 'source' ? 'source' : 'training') + '-viewport .return-current').click();
    await currentVisible(page, manual);
    assert.ok(await wide.evaluate(el => el.scrollLeft > 0));
    await page.waitForFunction(() => window.__training.snapshot().status === 'paused');
    // A layout/scroll event after playback stops must not pull the viewport back.
    await wide.evaluate(el => new Promise(resolve => {
      el.scrollLeft = 0;
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    }));
    assert.equal(await wide.evaluate(el => el.scrollLeft), 0);
  });
}

test('训练和校对视图：超宽小节两端分别在屏外时保留弧线和连音数字', async t => {
  const row = Array.from({length: 28}, (_, i) => ({
    id: 'w' + i, degree: 2, accidental: '#', octave: 0,
    annotation: {durationTicks: 96, dotted: true, measureEnd: i % 7 === 6},
  }));
  const arc = (id, start, end) => ({id, type: 'slur', fromNoteId: 'w' + start, toNoteId: 'w' + end});
  const fixture = followFixture([row, notes], [
    {...arc('across', 0, 6), number: 7, normal: 4},
    arc('left', 0, 1), arc('right', 5, 6), arc('partial', 0, 3),
    {...arc('cross', 0, 1), toNoteId: notes[0].id},
  ]);
  const page = await openSong(t, fixture, {width: 920, height: 640});
  async function check(root) {
    const first = root.locator('[data-row="0"] .engraved-row').first();
    const measure = first.locator('.measure-scroll').first();
    await first.locator('[data-arc-id="left"]').waitFor({state: 'attached'});
    assert.equal(await first.locator('[data-arc-id="across"] text').textContent(), '7');
    await measure.evaluate(el => { el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2; });
    await first.locator('[data-arc-id="left"]').waitFor({state: 'detached'});
    assert.equal(await first.locator('[data-arc-id="right"]').count(), 0);
    assert.equal(await first.locator('[data-arc-id="partial"] .connection-arc').count(), 1);
    assert.equal(await root.locator('[data-arc-id="cross"] [data-connection="outgoing"]').count(), 1);
    assert.equal(await root.locator('[data-arc-id="cross"] [data-connection="incoming"]').count(), 1);
    const path = first.locator('[data-arc-id="across"] .connection-arc');
    assert.equal(await path.count(), 1);
    // Compare path geometry, not the browser's paint bounds (which include the stroke).
    const span = await path.evaluate(el => el.getBBox().width);
    const clip = await measure.evaluate(el => el.getBoundingClientRect().width);
    assert.ok(Math.abs(span - clip) < 0.5, `arc span ${span}, measure width ${clip}`);
    assert.equal(await first.locator('[data-arc-id="across"] text').textContent(), '7');
  }
  await check(page.locator('.score-scroll'));
  await page.getByRole('button', {name: '修正乐谱', exact: true}).click();
  await check(page.frameLocator('iframe[title="歌曲编辑"]').locator('.editor'));
});
