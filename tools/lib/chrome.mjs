/**
 * Minimal headless Chrome driver over the DevTools protocol.
 * No Playwright, no Puppeteer, no npm: Node 22+ ships a WebSocket client.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
].filter(Boolean);

export function chromePath() {
  const found = CANDIDATES.find((candidate) => existsSync(candidate));
  if (!found) throw new Error('Chrome not found. Set CHROME_PATH to the browser executable.');
  return found;
}

export async function launchChrome() {
  const profile = mkdtempSync(join(tmpdir(), 'sokerijet-chrome-'));
  const proc = spawn(
    chromePath(),
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank'
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('Chrome did not expose a debugging port in 20s.')), 20000);
    const onData = (chunk) => {
      buffer += chunk.toString();
      const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited with code ${code} before the debugging port was ready.`));
    });
  });

  return {
    wsUrl,
    close() {
      try {
        proc.kill();
      } catch {
        /* already gone */
      }
      try {
        rmSync(profile, { recursive: true, force: true });
      } catch {
        /* Windows may still hold a file; the OS temp cleaner handles it */
      }
    }
  };
}

class CDP {
  constructor(url) {
    this.url = url;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async ready() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('Could not open the DevTools socket.')), { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(`${message.error.message} (${message.error.code})`));
        else resolve(message.result);
        return;
      }
      const key = `${message.sessionId || ''}:${message.method}`;
      for (const listener of this.listeners.get(key) || []) listener(message.params);
    });
  }

  send(method, params = {}, sessionId = undefined) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`DevTools timeout: ${method}`));
      }, 25000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  waitFor(method, sessionId = '', timeout = 20000) {
    return new Promise((resolve, reject) => {
      const key = `${sessionId}:${method}`;
      const listeners = this.listeners.get(key) || [];
      const timer = setTimeout(() => {
        this.listeners.set(key, (this.listeners.get(key) || []).filter((fn) => fn !== onEvent));
        reject(new Error(`Timed out waiting for ${method}`));
      }, timeout);
      const onEvent = (params) => {
        clearTimeout(timer);
        this.listeners.set(key, (this.listeners.get(key) || []).filter((fn) => fn !== onEvent));
        resolve(params);
      };
      listeners.push(onEvent);
      this.listeners.set(key, listeners);
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

/**
 * Open one page, run the callback, then close the tab.
 * viewport is in CSS pixels at deviceScaleFactor 1.
 */
export async function withPage(browser, { url, width = 1440, height = 900 }, callback) {
  const cdp = new CDP(browser.wsUrl);
  await cdp.ready();
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: width,
    screenHeight: height
  });
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
  });

  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  };

  const loaded = cdp.waitFor('Page.loadEventFired', sessionId, 20000).catch(() => null);
  await send('Page.navigate', { url });
  await loaded;
  await evaluate('(async () => { await document.fonts.ready; await new Promise((r) => setTimeout(r, 300)); return true; })()');

  const screenshot = async () => {
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    return Buffer.from(data, 'base64');
  };

  try {
    return await callback({ send, evaluate, screenshot, sessionId });
  } finally {
    await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    cdp.close();
  }
}

export function serverBase() {
  return process.env.SOKERIJET_URL || 'http://127.0.0.1:4173';
}
