// Capture Torchhold's staged scenes in headless Chrome, via the DevTools
// protocol (Node 22+ has a global WebSocket, so no dependencies).
//
//   node shoot.mjs
//
// Reads shots.json, starts serve.ts on port 8123, opens each ?shot= scene,
// waits for window.__shotReady, checks the image actually holds a scene
// (not a blank canvas), and writes screenshots/<name>. Exits non-zero when a
// scene fails to load, logs a page error, or captures an empty frame.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const CHROME = process.env.CHROME_PATH || '/opt/meta-chromium/chrome';
const SERVE_PORT = 8123;
const DEBUG_PORT = 9223;
const ORIGIN = `http://127.0.0.1:${SERVE_PORT}`;
// The capture can run from file://, where Chrome's local-network access check
// does not apply; the game is classic scripts and runs offline like the entry.
const BASE = process.env.SHOOT_BASE || ORIGIN;
const PAGE = BASE.startsWith('http') ? `${BASE}/index.html` : `${BASE}/game/index.html`;
// This Hatch build of Chromium refuses to start without a signed WebGL
// domain policy. The all-origins contract is fine for a local screenshot run.
const POLICY_FILE = '/tmp/torchhold-webgl-policy.txt';
const POLICY = 'hatch-webgl-all-origins-v1\n';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(url, tries = 80) {
  for (let i = 0; i < tries; i++) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {
      /* not up yet */
    }
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${url}`);
}

/* ---------------- a very small DevTools protocol client ---------------- */

class CDP {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.socket = null;
  }

  async connect() {
    this.socket = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', () => reject(new Error('CDP socket failed')), { once: true });
    });
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== undefined) {
        const waiter = this.pending.get(message.id);
        if (!waiter) return;
        this.pending.delete(message.id);
        if (message.error) waiter.reject(new Error(message.error.message));
        else waiter.resolve(message.result);
      } else {
        this.events.push(message);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.socket?.close();
  }
}

/* ---------------- page helpers ---------------- */

const PAGE_ERRORS = new Set(['error']);

function collectErrors(events) {
  const out = [];
  for (const event of events) {
    if (event.method === 'Runtime.exceptionThrown') {
      const details = event.params.exceptionDetails;
      out.push(details.exception?.description || details.text || 'uncaught exception');
    } else if (event.method === 'Log.entryAdded' && PAGE_ERRORS.has(event.params.entry.level)) {
      out.push(event.params.entry.text);
    } else if (event.method === 'Runtime.consoleAPICalled' && PAGE_ERRORS.has(event.params.type)) {
      out.push(event.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
  }
  return out;
}

async function evaluate(client, expression) {
  const result = await client.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  }
  return result.result.value;
}

/** Mean, variance and rough colour count of a JPEG, decoded by the browser. */
async function inspectImage(client, base64) {
  return evaluate(
    client,
    `new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let sum = 0, sumSq = 0, n = 0;
        const colors = new Set();
        for (let i = 0; i < data.length; i += 4 * 29) {
          const v = (data[i] + data[i + 1] + data[i + 2]) / 3;
          sum += v;
          sumSq += v * v;
          n++;
          if (colors.size < 6000) colors.add((data[i] >> 4) + ',' + (data[i + 1] >> 4) + ',' + (data[i + 2] >> 4));
        }
        const mean = sum / n;
        resolve({ width: img.width, height: img.height, mean, variance: sumSq / n - mean * mean, colors: colors.size });
      };
      img.onerror = () => resolve({ error: 'image did not decode' });
      img.src = 'data:image/jpeg;base64,${base64}';
    })`
  );
}

/* ---------------- main ---------------- */

const shots = JSON.parse(await readFile(join(here, 'shots.json'), 'utf8'));
await mkdir(join(here, 'screenshots'), { recursive: true });

const server = spawn(process.execPath, [join(here, 'serve.ts'), '--port', String(SERVE_PORT)], {
  cwd: here,
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (chunk) => process.stdout.write(String(chunk)));
server.stderr.on('data', (chunk) => process.stderr.write(String(chunk)));

await writeFile(POLICY_FILE, POLICY);
const policySha = createHash('sha256').update(POLICY).digest('hex');

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--mute-audio',
    '--allow-file-access-from-files',
    '--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessChecksWarn,LocalNetworkAccessForNavigations,LocalNetworkAccessForSubframeNavigations,LocalNetworkAccessForWorkers,PrivateNetworkAccessSendPreflights',
    // Keep Chrome's local-network check from blocking the local server under
    // headless DevTools; harmless when capturing from file://.
    `--ip-address-space-overrides=127.0.0.1:${SERVE_PORT}=public`,
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    `--hatch-webgl-allowed-domains-file=${POLICY_FILE}`,
    `--hatch-webgl-allowed-domains-sha256=${policySha}`,
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=/tmp/torchhold-chrome-${process.pid}`,
    '--window-size=1440,900',
    ...(process.env.EXTRA_FLAGS ? process.env.EXTRA_FLAGS.split(' ').filter(Boolean) : []),
    PAGE,
  ],
  { stdio: ['ignore', 'ignore', 'pipe'] }
);
chrome.stderr.on('data', (chunk) => process.stderr.write(String(chunk)));

let failed = false;
try {
  await waitFor(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
  await waitFor(`${ORIGIN}/index.html`);

  // The tab is opened on the game's origin by Chrome itself (it is the
  // startup URL): about:blank -> 127.0.0.1 trips Chrome's local-network
  // access check, while a browser-initiated navigation is allowed.
  const listed = await (await waitFor(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
  const target = listed.find((t) => t.type === 'page' && (t.url.startsWith(ORIGIN) || t.url.startsWith(BASE)));
  if (!target) throw new Error('the game tab did not open');

  const client = new CDP(target.webSocketDebuggerUrl);
  await client.connect();
  await client.send('Page.enable');
  await client.send('Runtime.enable');
  await client.send('Log.enable');
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  for (const shot of shots) {
    client.events.length = 0;
    const url = `${PAGE}${shot.query}`;
    const loaded = new Promise((resolve) => {
      const timer = setInterval(() => {
        if (client.events.some((e) => e.method === 'Page.loadEventFired')) {
          clearInterval(timer);
          resolve();
        }
      }, 50);
      setTimeout(() => {
        clearInterval(timer);
        resolve();
      }, 20000);
    });
    await client.send('Page.navigate', { url });
    await loaded;

    // Wait for the staged scene to say it has drawn.
    let ready = false;
    for (let i = 0; i < 300; i++) {
      ready = await evaluate(client, 'window.__shotReady === true');
      if (ready) break;
      await sleep(100);
    }
    if (!ready) {
      const hint = await evaluate(
        client,
        `JSON.stringify({
          ready: window.__shotReady,
          scene: window.__shotScene,
          state: window.THREE ? "three" : "no three",
          title: document.title,
          fatal: document.querySelector(".fatal")?.textContent || null,
          body: document.body.innerText.slice(0, 200)
        })`
      ).catch((error) => `no page (${error.message})`);
      const errors = collectErrors(client.events);
      throw new Error(`${shot.name}: scene never became ready (${hint}) ${errors.join(' | ')}`);
    }

    // Let the CSS transition on the warning/vignette finish.
    await sleep(400);
    const capture = await client.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality: shot.quality || 86,
      captureBeyondViewport: false,
    });
    const bytes = Buffer.from(capture.data, 'base64');
    const stats = await inspectImage(client, capture.data);
    const errors = collectErrors(client.events);

    const problems = [];
    if (errors.length) problems.push(`page errors: ${errors.join(' | ')}`);
    if (!bytes.length) problems.push('empty capture');
    if (bytes.length > 262144) problems.push(`image is ${bytes.length} bytes, over the 256 KiB cap`);
    if (stats.error) problems.push(stats.error);
    else {
      if (stats.width < 1000 || stats.height < 700) problems.push(`unexpected size ${stats.width}x${stats.height}`);
      if (stats.mean < 8 || stats.mean > 246) problems.push(`image is nearly uniform (mean ${stats.mean.toFixed(1)})`);
      if (stats.variance < 90) problems.push(`image has no detail (variance ${stats.variance.toFixed(1)})`);
      if (stats.colors < 12) problems.push(`only ${stats.colors} colours: not a rendered scene`);
    }

    if (problems.length) {
      failed = true;
      console.error(`FAIL ${shot.name}: ${problems.join('; ')}`);
    } else {
      await writeFile(join(here, 'screenshots', shot.name), bytes);
      console.log(
        `ok   ${shot.name} (${bytes.length} bytes, ${stats.width}x${stats.height}, mean ${stats.mean.toFixed(
          1
        )}, variance ${stats.variance.toFixed(1)}, ${stats.colors}+ colours)`
      );
    }
  }

  // The melting warning is a behaviour, not a picture: drive the staged night
  // scene, damage the Heartstone past the threshold and read the DOM back.
  try {
    client.events.length = 0;
    await client.send('Page.navigate', { url: `${PAGE}?shot=night&seed=7` });
    // Wait for the new document, so __shotReady from the previous scene cannot
    // short-circuit the wait.
    for (let i = 0; i < 200; i++) {
      if (client.events.some((e) => e.method === 'Page.loadEventFired')) break;
      await sleep(50);
    }
    let ready = false;
    for (let i = 0; i < 200; i++) {
      ready = await evaluate(client, 'window.__shotReady === true');
      if (ready) break;
      await sleep(100);
    }
    if (!ready) throw new Error('night scene did not become ready');

    const damage = await evaluate(
      client,
      `(() => {
        const game = window.Torchhold.game;
        game.world.heartstone.decay = game.decay.meltTimeFor(window.Torchhold.Blocks.HEARTSTONE) * 0.62;
        game.updateHeartWarning();
        return true;
      })()`
    );
    if (!damage) throw new Error('could not damage the Heartstone');
    await sleep(700);
    const shown = await evaluate(
      client,
      `(() => {
        const el = document.getElementById('heart-warning');
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        return {
          hidden: el.classList.contains('hidden'),
          text: document.getElementById('heart-warning-time').textContent,
          fill: document.getElementById('heart-warning-fill').style.width,
          vignette: Number(document.getElementById('danger-vignette').style.opacity),
          box: { x: box.x, y: box.y, w: box.width, h: box.height },
          display: style.display,
          visibility: style.visibility,
          opacity: style.opacity,
          bg: style.backgroundColor,
          z: style.zIndex,
          check: el.checkVisibility ? el.checkVisibility() : null,
          copies: document.querySelectorAll('#heart-warning').length,
          parent: el.parentElement?.id,
          offsetParent: el.offsetParent?.id || el.offsetParent?.tagName,
          stack: document.elementsFromPoint(box.x + 20, box.y + 20).slice(0, 6).map((n) => n.id || n.className || n.tagName)
        };
      })()`
    );
    const warningProblems = [];
    if (shown.hidden) warningProblems.push('warning stayed hidden at 62% damage');
    if (!/Melts in \d+s/.test(shown.text)) warningProblems.push(`countdown missing (${shown.text})`);
    if (shown.fill !== '62%') warningProblems.push(`fill is ${shown.fill}, expected 62%`);
    if (!(shown.vignette > 0.2)) warningProblems.push(`vignette opacity is ${shown.vignette}`);

    await evaluate(
      client,
      '(() => { const game = window.Torchhold.game; game.world.heartstone.decay = 0; game.updateHeartWarning(); })()'
    );
    await sleep(100);
    const cleared = await evaluate(client, "document.getElementById('heart-warning').classList.contains('hidden')");
    if (!cleared) warningProblems.push('warning did not clear when the Heartstone was safe');

    if (process.env.WARN_SHOT) {
      await evaluate(
        client,
        `(() => {
          const d = document.createElement('div');
          d.style.cssText = 'position:fixed;top:180px;left:180px;width:300px;height:120px;background:#ff00ff;color:#000;z-index:9999;font:16px monospace';
          d.textContent = 'PAINT MARKER';
          document.body.appendChild(d);
          const w = document.getElementById('heart-warning');
          w.style.animation = 'none';
          w.style.background = '#ff0000';
          w.style.color = '#fff';
          w.style.zIndex = '9999';
          const clone = w.cloneNode(true);
          clone.id = 'warning-clone';
          clone.classList.remove('hidden');
          clone.style.animation = 'none';
          clone.style.position = 'fixed';
          clone.style.top = '340px';
          clone.style.left = '400px';
          clone.style.transform = 'none';
          document.body.appendChild(clone);
        })()`
      );
      await sleep(300);
      const shot = await client.send('Page.captureScreenshot', { format: 'jpeg', quality: 84 });
      await writeFile('/tmp/torchhold-warning.jpg', Buffer.from(shot.data, 'base64'));
    }

    if (warningProblems.length) {
      failed = true;
      console.error(`FAIL heart warning: ${warningProblems.join('; ')}`);
    } else {
      console.log(
        `ok   heart warning ("${shown.text}", fill ${shown.fill}, vignette ${shown.vignette}, box ${shown.box.x},${shown.box.y} ${shown.box.w}x${shown.box.h}, ${shown.display}/${shown.visibility}/${shown.opacity}, bg ${shown.bg}, z ${shown.z}, check ${shown.check}, copies ${shown.copies}, parent ${shown.parent}, offsetParent ${shown.offsetParent}, stack ${shown.stack.join(' > ')})`
      );
    }
  } catch (error) {
    failed = true;
    console.error('heart warning check failed:', error.message);
  }

  client.close();
} catch (error) {
  failed = true;
  console.error('screenshot run failed:', error.message);
} finally {
  chrome.kill('SIGTERM');
  server.kill('SIGTERM');
}

process.exit(failed ? 1 : 0);
