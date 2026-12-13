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

async function openSong(t) {
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.route('**/api/library', route => route.fulfill({json: {revision: 1, songs: [song]}}));
  await page.route('**/api/practice', route => route.fulfill({json: {revision: 1, value: {activeId: song.id}}}));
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
