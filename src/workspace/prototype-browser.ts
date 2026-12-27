import { isAbsolute, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { chromiumEnvironment, installedChromium } from "../kit/browser/chromium-executable.js";
import { withFileLock } from "../storage/file-lock.js";

const timeout = 12_000;
type Size = { width: number; height: number };

async function launch(signal: AbortSignal) {
  const { chromium } = await import("playwright-core");
  signal.throwIfAborted();
  const cached = chromium.executablePath();
  const override = process.env.FORMICAND_BROWSER_EXECUTABLE;
  const executablePath = override ?? installedChromium(cached);
  if (!isAbsolute(executablePath)) throw new Error("Invalid browser location.");
  const options = { headless: true, timeout: 6000 };
  // Production ships the headless shell. Use Playwright's matching shell
  // in development too, falling back to a full browser on shell-less installs.
  if (!override && executablePath === cached) {
    try {
      return await chromium.launch(options);
    } catch (error) {
      if (!(error instanceof Error && error.message.includes("Executable doesn't exist"))) throw error;
      signal.throwIfAborted();
    }
  }
  return chromium.launch({ ...options, executablePath, env: chromiumEnvironment(executablePath) });
}

// One owner per Maestro, never shared with browser-use. Reuse the executable
// during a design turn, but give every request a fresh, offline context.
export class PrototypeBrowser {
  private browser?: Promise<Browser>;
  private closing?: Promise<void>;
  private turn = new AbortController();
  private idle?: NodeJS.Timeout;

  constructor(
    private readonly workspaceRoot: string,
    private readonly idleMs = 10000
  ) {}

  async close() {
    // Invalidate work still waiting for the lock or a browser process.
    const turn = this.turn;
    this.turn = new AbortController();
    const closing = this.release();
    turn.abort();
    await closing;
  }

  private async release() {
    clearTimeout(this.idle);
    // Abort, idle expiry and the two Pi shutdown hooks can race. Share the
    // close, including a process whose launch has not returned a handle yet.
    if (!this.browser) return this.closing;
    // render() awaits the launch itself and reports its error. Failed starts
    // leave no handle to dispose. Only a failed close should reject shutdown.
    const closing = this.browser.then(
      (browser) => browser.close(),
      () => undefined
    );
    this.browser = undefined;
    this.closing = closing;
    try {
      await closing;
    } finally {
      this.closing = undefined;
    }
  }

  async capture(size: Size, signal: AbortSignal | undefined, draw: (page: Page) => Promise<Buffer[]>) {
    signal?.throwIfAborted();
    const limit = AbortSignal.timeout(timeout);
    const deadline = AbortSignal.any([this.turn.signal, limit, ...(signal ? [signal] : [])]);
    // Maestro sessions can be separate processes. Serialize only screenshot
    // work for this workspace, never file publication or user interaction.
    const job = withFileLock(
      join(this.workspaceRoot, ".prototype-preview"),
      () => this.render(size, deadline, draw),
      { timeoutMs: timeout, retryMs: 80 }
    );
    // Neither the lock queue nor launch is abortable. Return control at once.
    // The owner checks the signal on acquisition and again after launch.
    let abort!: () => void;
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => reject(deadline.reason);
    });
    deadline.addEventListener("abort", abort, { once: true });
    try {
      return await Promise.race([job, cancelled]);
    } finally {
      deadline.removeEventListener("abort", abort);
    }
  }

  private async render(size: Size, signal: AbortSignal, draw: (page: Page) => Promise<Buffer[]>) {
    signal.throwIfAborted();
    clearTimeout(this.idle);
    const stop = () => {
      void this.release().catch((error: unknown) => console.warn("Closing prototype preview", error));
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      if (this.closing) await this.closing;
      let browser = await this.browser;
      signal.throwIfAborted();
      if (!browser?.isConnected()) {
        this.browser = launch(signal);
        browser = await this.browser;
        signal.throwIfAborted();
      }
      // browser.newPage owns and closes its private context with the page.
      const page = await browser.newPage({
        viewport: { width: size.width, height: size.height },
        offline: true,
        serviceWorkers: "block",
        acceptDownloads: false,
        deviceScaleFactor: 1,
        reducedMotion: "reduce"
      });
      const images = await draw(page);
      await page.close();
      signal.throwIfAborted();
      if (this.idleMs) this.idle = setTimeout(stop, this.idleMs).unref();
      else await this.release();
      return images;
    } catch (error) {
      await this.release();
      throw error;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }
}
