// End-to-end smoke test against the built app (npm run build first).
// The voice model is replaced by a fake worker that returns tones, so the real player,
// buffering, highlighting and UI are exercised without downloading 90 MB.
import { createRequire } from 'node:module';
import { execSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
let pw;
try { pw = require('playwright'); } catch { pw = require(execSync('npm root -g').toString().trim() + '/playwright'); }

const root = fileURLToPath(new URL('../..', import.meta.url));
const shots = process.env.SHOTS || '/tmp';
const server = spawn('npx', ['vite', 'preview', '--port', '4317', '--strictPort'], { cwd: root, stdio: 'ignore' });
for (let i = 0; i < 100; i++) {
  try { if ((await fetch('http://localhost:4317/')).ok) break; } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 100));
}

const step = (m) => console.log('·', m);
const fail = (m) => { console.error('FAIL:', m); process.exitCode = 1; };
const browser = await pw.chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.addInitScript(() => {
    window.__synth = [];
    window.__synthDelay = 20;
    window.__spoken = [];
    // Headless Chromium has no system voices: stand in for the phone voice.
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onend && u.onend(), 80); },
        cancel() {}, getVoices() { return []; }, addEventListener() {},
      },
    });
    const Real = window.Worker;
    window.Worker = function (url, opts) {
      if (String(url).includes('llm')) {
        // Fake on-device language model: streams a canned answer built from the question's excerpts.
        const llm = new EventTarget();
        const send = (data, ms) => setTimeout(() => llm.dispatchEvent(new MessageEvent('message', { data })), ms);
        llm.postMessage = (m) => {
          if (m.type === 'load') { send({ type: 'progress', loaded: 1e8, total: 4e8 }, 5); send({ type: 'progress', loaded: 4e8, total: 4e8 }, 20); send({ type: 'ready' }, 40); }
          if (m.type === 'ask') {
            window.__llmPrompts = [...(window.__llmPrompts ?? []), m.messages.at(-1).content];
            send({ type: 'partial', id: m.id, text: 'Battery life' }, 30);
            send({ type: 'done', id: m.id, text: 'Battery life matters, so the **reader** saves power.' }, 60);
          }
        };
        llm.terminate = () => {};
        return llm;
      }
      if (!String(url).includes('kokoro')) return new Real(url, opts);
      const fake = new EventTarget();
      const emit = (data) => setTimeout(() => fake.dispatchEvent(new MessageEvent('message', { data })), 5);
      fake.postMessage = (m) => {
        if (m.type === 'load') { emit({ type: 'progress', loaded: 5e7, total: 9e7 }); setTimeout(() => emit({ type: 'progress', loaded: 9e7, total: 9e7 }), 30); setTimeout(() => emit({ type: 'ready' }), 60); }
        if (m.type === 'synth') {
          window.__synth.push({ text: m.text, at: performance.now() });
          // 0.25 s of tone per sentence keeps the test fast.
          const sr = 24000, n = sr / 4, a = new Float32Array(n);
          for (let i = 0; i < n; i++) a[i] = 0.2 * Math.sin(i / 8);
          const d = window.__synthDelay;
          setTimeout(() => fake.dispatchEvent(new MessageEvent('message', { data: { type: 'audio', id: m.id, samples: a, sampleRate: sr, ms: d } })), d);
        }
      };
      fake.terminate = () => {};
      return fake;
    };
  });

  await page.goto('http://localhost:4317/');
  await page.getByText('Listen to any PDF.').waitFor();
  await page.screenshot({ path: `${shots}/1-library.png` });

  await page.setInputFiles('input[type=file]', `${root}/tests/fixtures/two-column.pdf`);
  await page.locator('.reader h2', { hasText: 'Listening to Documents' }).waitFor();
  const blocks = await page.locator('.reader').innerText();
  if (blocks.includes('Journal of Everyday Testing')) fail('running header shown');
  if (!blocks.includes('Skipped while reading')) fail('references not collapsed');
  if ((await page.locator('.table-wrap td').count()) !== 9) fail('table not rendered');
  await page.screenshot({ path: `${shots}/2-reader.png` });

  // Play: fake model "downloads", then sentences are synthesized and highlighted in order.
  step('Play: fake model "downloads", then sentences are synthesized and highlighted in order.');
  await page.locator('.play').click();
  await page.waitForFunction(() => document.querySelector('.s.on')?.textContent?.includes('People increasingly'), null, { timeout: 15000 });
  await page.screenshot({ path: `${shots}/3-playing.png` });
  await page.waitForFunction(() => document.querySelector('.s.on')?.textContent?.startsWith('We tested'), null, { timeout: 20000 });
  const synth = await page.evaluate(() => window.__synth.map((s) => s.text));
  if (!synth.some((t) => t.includes('for example,'))) fail('speech text not normalized');
  if (synth.some((t) => /Reading aloud/.test(t))) fail('references were synthesized');

  // Pause stops synthesis entirely (battery).
  step('Pause stops synthesis entirely (battery).');
  await page.locator('.play').click();
  const before = await page.evaluate(() => window.__synth.length);
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => window.__synth.length);
  if (after !== before) fail(`synthesis continued while paused (${before} → ${after})`);

  // Tap a sentence to jump there.
  step('Tap a sentence to jump there.');
  await page.locator('.s', { hasText: 'Listening works when the noise is gone.' }).click();
  await page.waitForFunction(() => document.querySelector('.s.on')?.textContent?.startsWith('Listening works'), null, { timeout: 10000 });
  await page.locator('.play').click();

  // Replays come from the cache: going back re-synthesizes nothing.
  step('Replays come from the cache: going back re-synthesizes nothing.');
  const n0 = await page.evaluate(() => window.__synth.length);
  await page.locator('.s', { hasText: 'People increasingly' }).click();
  await page.waitForFunction(() => document.querySelector('.s.on')?.textContent?.includes('Earlier tools'), null, { timeout: 10000 });
  await page.locator('.play').click();
  const n1 = await page.evaluate(() => window.__synth.length);
  if (n1 !== n0) fail(`cached sentences were re-synthesized (${n0} → ${n1})`);

  // Key points mode dims the rest.
  step('Key points mode dims the rest.');
  await page.getByRole('button', { name: 'Key', exact: true }).click();
  if ((await page.locator('.s.dim').count()) === 0) fail('key points mode dimmed nothing');
  await page.screenshot({ path: `${shots}/4-keypoints.png` });
  await page.getByRole('button', { name: 'Key', exact: true }).click();

  // Ask the document.
  step('Ask the document.');
  await page.getByRole('button', { name: 'Ask the document' }).click();
  await page.getByLabel('Question').fill('what about battery?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await page.locator('.answer', { hasText: 'Battery life matters' }).first().waitFor();
  await page.screenshot({ path: `${shots}/5-ask.png` });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // Smart answers: opt in, ask, get a short answer grounded in the passages search found.
  step('Smart answers (on-device model, mocked).');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.locator('.row', { hasText: 'Smart answers' }).locator('input').check();
  await page.getByRole('button', { name: 'Close Settings' }).click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Ask the document' }).click();
  await page.getByLabel('Question').fill('why does battery matter?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await page.locator('.answer.smart', { hasText: 'the reader saves power' }).waitFor({ timeout: 10000 });
  const prompt = await page.evaluate(() => window.__llmPrompts?.[0] ?? '');
  if (!prompt.includes('Battery life matters to every listener') || !prompt.includes('why does battery matter?')) fail('model prompt missing excerpts or question');
  if ((await page.locator('.answer').count()) < 2) fail('search results should still show under the smart answer');
  await page.screenshot({ path: `${shots}/5b-smart.png` });
  const before2 = await page.evaluate(() => window.__synth.length);
  await page.locator('.answer.smart').getByRole('button', { name: 'Listen' }).click();
  await page.waitForFunction((n) => window.__synth.length > n, before2, { timeout: 10000 });
  const spoken = await page.evaluate(() => window.__synth.at(-1).text);
  if (spoken.includes('*')) fail('markdown leaked into speech');
  await page.locator('.play').click();

  // Chapters.
  step('Chapters.');
  await page.getByRole('button', { name: 'Chapters' }).click();
  await page.locator('.chapter', { hasText: '3 Results' }).click();
  await page.waitForFunction(() => document.querySelector('.s.on')?.textContent?.startsWith('3 Results'), null, { timeout: 5000 });

  // Settings render, and progress persists across reloads.
  step('Settings render, and progress persists across reloads.');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByText('Voice and battery').waitFor();
  await page.screenshot({ path: `${shots}/6-settings.png` });
  await page.waitForTimeout(1800);
  await page.reload();
  await page.locator('.doc-card').first().waitFor();
  const card = await page.locator('.doc-card').first().innerText();
  if (!/listened/.test(card)) fail('progress not saved: ' + card);
  await page.locator('.doc-card .meta').first().click();
  await page.waitForFunction(() => document.querySelector('.s.on')?.textContent?.startsWith('3 Results'), null, { timeout: 5000 });

  // Dark mode screenshot.
  step('Dark mode screenshot.');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: `${shots}/7-dark.png` });

  // Scanned PDF: text is recognized on the device, then cleaned like any other page.
  step('Scanned PDF is recognized with OCR.');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('button', { name: 'Back to library' }).click();
  await page.setInputFiles('input[type=file]', `${root}/tests/fixtures/scanned-text.pdf`);
  await page.locator('.reader h2, .reader h3').first().waitFor({ timeout: 60000 });
  const scanText = await page.locator('.reader p, .reader h2, .reader h3').allInnerTexts();
  const joined = scanText.join(' | ');
  console.log('  OCR text:', joined);
  if (!/quarterly budget was approved/i.test(joined)) fail('OCR missed body text');
  if (!/Scanned Memo/.test(joined) || !/Next Steps/.test(joined)) fail('OCR headings missing');
  if (/ACME Internal Memo/i.test(joined)) fail('OCR running header not removed');
  if (/\bPage \d\b/.test(joined)) fail('OCR page numbers not removed');
  if (!(await page.locator('.scan-note').innerText()).includes('recognized')) fail('OCR note missing');
  await page.screenshot({ path: `${shots}/8-ocr.png` });

  // A phone too slow for live synthesis (like the user's iPhone): no long silence, then Prepare fixes it.
  step('Slow phone: stall guard switches to the phone voice, then Prepare makes natural audio.');
  // Like the recording: the first sentence plays, then the next one takes far too long to make.
  await page.locator('.play').click();
  await page.waitForFunction(() => window.__synth.length >= 1 && document.querySelector('.s.on'), null, { timeout: 10000 });
  await page.locator('.play').click(); // pause
  await page.evaluate(() => (window.__synthDelay = 15000));
  await page.locator('.reader p .s').last().click(); // jump to a sentence with no audio yet
  await page.locator('.status', { hasText: 'Tap here to prepare' }).waitFor({ timeout: 9000 });
  await page.waitForFunction(() => window.__spoken.length > 0, null, { timeout: 5000 });
  await page.screenshot({ path: `${shots}/9-slow-fallback.png` });
  await page.evaluate(() => (window.__synthDelay = 20));
  await page.locator('.status').click();
  await page.locator('.toast', { hasText: 'Natural audio is ready' }).waitFor({ timeout: 20000 });
  await page.locator('.status', { hasText: 'Natural voice · prepared' }).waitFor({ timeout: 5000 });
  // Even though this phone is "slow", a prepared document plays natural audio straight from storage.
  await page.evaluate(() => (window.__synthDelay = 15000));
  const before3 = await page.evaluate(() => window.__synth.length);
  await page.locator('.s').first().click();
  await page.waitForFunction(() => document.querySelector('.player .play')?.getAttribute('aria-label') === 'Pause', null, { timeout: 5000 });
  await page.waitForTimeout(1500);
  if ((await page.locator('.status').innerText()).includes('Making the next sentence')) fail('prepared document still waits for synthesis');
  if ((await page.evaluate(() => window.__synth.length)) !== before3) fail('prepared document re-synthesized audio');
  await page.screenshot({ path: `${shots}/10-prepared.png` });

  const real = errors.filter((e) => !/favicon|ERR_|net::/.test(e));
  if (real.length) fail('page errors: ' + real.join(' | '));
  console.log(process.exitCode ? 'E2E FAILED' : 'E2E OK', `(${synth.length} sentences synthesized during first listen)`);
} finally {
  await browser.close();
  server.kill();
}
