// The page in a real browser, for tests of what a person clicks and reads. It drives the Chrome of this computer
// over its own debugging port, so no package is needed.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { until } from './index.ts';
import type { Json } from './index.ts';

const CHROME = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(
  (path) => path && existsSync(path),
);

/** For a test's `skip`. GitHub's computers have Chrome, so there it is never skipped. */
export const noBrowser = CHROME || process.env.CI ? false : 'There is no Chrome on this computer.';

export class Page {
  /** What went wrong inside the page. A test ends with looking that it is empty. */
  readonly errors: string[] = [];
  readonly #socket: WebSocket;
  readonly #answers = new Map<number, (message: Json) => void>();
  #count = 0;

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(String(data));
      this.#answers.get(message.id)?.(message);
      this.#answers.delete(message.id);
      if (message.method === 'Runtime.exceptionThrown') {
        const { text, exception } = message.params.exceptionDetails;
        this.errors.push(exception?.description ?? text);
      }
      if (message.method === 'Log.entryAdded' && message.params.entry.source === 'security') {
        this.errors.push(message.params.entry.text);
      }
    });
  }

  async send(method: string, params: object = {}): Promise<Json> {
    const id = ++this.#count;
    const answer = new Promise<Json>((done) => this.#answers.set(id, done));
    this.#socket.send(JSON.stringify({ id, method, params }));
    const { result, error } = await answer;
    if (error) throw new Error(`${method}: ${error.message}`);
    return result;
  }

  async open(url: string): Promise<void> {
    await this.send('Page.navigate', { url });
    await this.shows('GramTVServer');
  }

  /** Runs JavaScript in the page and gives what it gives. */
  async run(script: string): Promise<Json> {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression: script,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  /** Waits until a text can be read somewhere on the page. */
  async shows(text: string): Promise<void> {
    try {
      await until(async () => (await this.text()).includes(text));
    } catch {
      throw new Error(`The page does not show “${text}” but:\n${await this.text()}`);
    }
  }

  async text(): Promise<string> {
    return this.run('document.body?.innerText ?? ""');
  }

  /** Fills in the field with this `name`. */
  async fill(name: string, value: string): Promise<void> {
    await until(() =>
      this.run(`(() => {
        const field = document.querySelector('[name=${JSON.stringify(name)}]');
        if (!field) return false;
        field.value = ${JSON.stringify(value)};
        for (const kind of ['input', 'change']) field.dispatchEvent(new Event(kind, { bubbles: true }));
        return true;
      })()`),
    );
  }

  /** Clicks the button with exactly this text, or one that fits a pattern, once it is there and on. */
  async click(text: string | RegExp, inside = 'body'): Promise<void> {
    const fits = typeof text === 'string' ? `text === ${JSON.stringify(text)}` : `${text}.test(text)`;
    try {
      await until(() =>
        this.run(`(() => {
          const button = [...document.querySelectorAll(${JSON.stringify(`${inside} button`)})].find((button) => {
            const text = button.textContent.trim();
            return ${fits} && !button.disabled;
          });
          button?.click();
          return button !== undefined;
        })()`),
      );
    } catch {
      throw new Error(`The page has no button “${text}”:\n${await this.text()}`);
    }
  }

  /** Saves a picture of the whole page, to look at while building. */
  async picture(file: string): Promise<void> {
    const { data } = await this.send('Page.captureScreenshot', { captureBeyondViewport: true });
    writeFileSync(file, Buffer.from(data, 'base64'));
  }
}

/** Opens an address in a browser of its own, which is gone when the test is over. */
export async function browse(test: TestContext, url: string): Promise<Page> {
  if (!CHROME) throw new Error('There is no Chrome on this computer.');
  const folder = mkdtempSync(join(tmpdir(), 'gramtv-chrome-'));
  // Without a sandbox, as not every computer allows one: it only ever opens the page under test.
  const program: ChildProcess = spawn(
    CHROME,
    ['--headless=new', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${folder}`, '--window-size=1920,1080', 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  test.after(async () => {
    const gone = once(program, 'exit');
    if (program.exitCode === null && program.kill()) await gone;
    rmSync(folder, { recursive: true, force: true, maxRetries: 10 });
  });
  let said = '';
  program.stderr!.on('data', (part) => (said += part));
  // On a busy computer Chrome alone can take more than 10 seconds to open, before there is any page.
  const door = await until(() => /ws:\/\/([^/]+)\//.exec(said)?.[1], 40).catch(() => {
    throw new Error(`Chrome did not open within 40 seconds. It said:\n${said}`);
  });
  const tabs = (await (await fetch(`http://${door}/json`)).json()) as Json[];
  const socket = new WebSocket(tabs.find((tab) => tab.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  const page = new Page(socket);
  await page.send('Runtime.enable');
  await page.send('Log.enable');
  await page.open(url);
  return page;
}
