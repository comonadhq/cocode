// oxlint-disable effecttsgo/node-builtin-import -- Hands a real file on disk to a real desktop browser.
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { INCOGNITO_BROWSER_PROFILE_ID } from "@cocode/contracts/browserProfile";
import * as HostProcess from "@cocode/shared/HostProcess";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { chromium, type Browser, type BrowserContext, type BrowserType } from "playwright-core";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { presentAsChrome, ServerBrowserContexts } from "./ServerBrowserContexts.ts";

const launches = {
  launch: vi.fn<BrowserType["launch"]>(),
  persistent: vi.fn<BrowserType["launchPersistentContext"]>(),
  mkdir: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
};
const launchChromium = chromium.launch.bind(chromium);
const launchPersistentChromium = chromium.launchPersistentContext.bind(chromium);

const makeContext = () => {
  const events = new NodeEvents.EventEmitter();
  let closed = false;
  return {
    on: vi.fn((event: string, listener: () => void) => events.on(event, listener)),
    pages: vi.fn(() => []),
    addInitScript: vi.fn(async () => {}),
    newPage: vi.fn(async () => ({ once: vi.fn() })),
    isClosed: () => closed,
    close: vi.fn(async () => {
      if (!closed) {
        closed = true;
        events.emit("close");
      }
    }),
  };
};

const makeBrowser = () => {
  const events = new NodeEvents.EventEmitter();
  const contexts: ReturnType<typeof makeContext>[] = [];
  return {
    created: contexts,
    contexts: () => contexts.filter((context) => !context.isClosed()),
    on: vi.fn((event: string, listener: () => void) => events.on(event, listener)),
    newContext: vi.fn(async () => {
      const context = makeContext();
      contexts.push(context);
      return context as unknown as BrowserContext;
    }),
    close: vi.fn(async () => {
      for (const context of contexts) await context.close();
      events.emit("disconnected");
    }),
  };
};

const options = () =>
  ({
    profilesDir: "/test/profiles",
    executable: vi.fn(async () => "/test/chromium"),
    env: {},
    chrome: { version: "157.0.8103.78", platform: "linux" as NodeJS.Platform },
    browserType: {
      launch: launches.launch,
      launchPersistentContext: launches.persistent,
    },
    fs: {
      mkdir: launches.mkdir,
      rm: launches.rm,
    },
  }) satisfies ConstructorParameters<typeof ServerBrowserContexts>[0];

const withLauncher = () => {
  const release = vi.fn(async () => {});
  return {
    release,
    configuration: {
      ...options(),
      launcher: vi.fn(async (executable: string) => ({ path: `${executable}-launcher`, release })),
    },
  };
};

beforeEach(() => {
  launches.launch.mockReset();
  launches.persistent.mockReset();
  launches.mkdir.mockClear();
  launches.rm.mockClear();
});

describe("ServerBrowserContexts", () => {
  it("closes the shared browser only after it holds no context for the idle period", async () => {
    vi.useFakeTimers();
    try {
      const first = makeBrowser();
      const second = makeBrowser();
      launches.launch
        .mockResolvedValueOnce(first as unknown as Browser)
        .mockResolvedValueOnce(second as unknown as Browser);
      const pool = new ServerBrowserContexts({ ...options(), idleBrowserMs: 10 });
      const agent = await pool.contextFor("default", "agent");
      await pool.scratchPage();
      await agent.close();
      await vi.advanceTimersByTimeAsync(10);
      expect(first.close).not.toHaveBeenCalled();
      await first.created[1]!.close();
      await vi.advanceTimersByTimeAsync(9);
      const next = await pool.contextFor("default", "next");
      await vi.advanceTimersByTimeAsync(10);
      expect(first.close).not.toHaveBeenCalled();
      await next.close();
      await vi.advanceTimersByTimeAsync(10);
      expect(first.close).toHaveBeenCalledOnce();
      await pool.contextFor("default", "later");
      expect(launches.launch).toHaveBeenCalledTimes(2);
      expect(second.newContext).toHaveBeenCalledOnce();
      await pool.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lazily shares one browser across concurrent isolated sessions and reuses each context", async () => {
    const browser = makeBrowser();
    const launch = Promise.withResolvers<Browser>();
    const started = Promise.withResolvers<void>();
    launches.launch.mockImplementation(() => {
      started.resolve();
      return launch.promise;
    });
    const { configuration, release } = withLauncher();
    const pool = new ServerBrowserContexts(configuration);
    expect(configuration.executable).not.toHaveBeenCalled();
    const first = pool.contextFor("default", "agent-a");
    const again = pool.contextFor("default", "agent-a");
    const second = pool.contextFor("default", "agent-b");
    const incognito = pool.contextFor(INCOGNITO_BROWSER_PROFILE_ID);
    await started.promise;
    // Playwright may retry the same path until the launch settles.
    expect(release).not.toHaveBeenCalled();
    launch.resolve(browser as unknown as Browser);
    const [a, reused, b, privateContext] = await Promise.all([first, again, second, incognito]);
    expect(release).toHaveBeenCalledTimes(1);
    expect(a).toBe(reused);
    expect(new Set([a, b, privateContext]).size).toBe(3);
    expect(launches.launch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ executablePath: "/test/chromium-launcher" }),
    );
    expect(launches.persistent).not.toHaveBeenCalled();
    expect(browser.newContext).toHaveBeenCalledWith({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    });
    await pool.close();
    expect(browser.close).toHaveBeenCalledTimes(1);
    for (const context of browser.created) expect(context.close).toHaveBeenCalled();
  });

  it("adds to the features Playwright disables instead of replacing them", async () => {
    launches.launch.mockResolvedValue(makeBrowser() as unknown as Browser);
    const browserType = Object.assign(Object.create(chromium), { launch: launches.launch });
    const pool = new ServerBrowserContexts({ ...options(), browserType });
    await pool.contextFor("default", "agent");
    const { args, ignoreDefaultArgs } = launches.launch.mock.calls[0]![0]!;
    const isFeatures = (arg: string) => arg.startsWith("--disable-features=");
    const replaced = (ignoreDefaultArgs as string[]).filter(isFeatures);
    expect(replaced).toEqual([expect.stringContaining("Translate")]);
    expect(args!.filter(isFeatures)).toEqual([`${replaced[0]},WebAssemblyTrapHandler`]);
    await pool.close();
  });

  it("keeps human profiles persistent without sharing their storage with agents", async () => {
    const human = makeContext();
    const browser = makeBrowser();
    launches.persistent.mockResolvedValue(human as unknown as BrowserContext);
    launches.launch.mockResolvedValue(browser as unknown as Browser);
    const { configuration, release } = withLauncher();
    const pool = new ServerBrowserContexts(configuration);
    const persistent = await pool.contextFor("work/team");
    expect(await pool.contextFor("work/team")).toBe(persistent);
    expect(await pool.contextFor("work/team", "agent")).not.toBe(persistent);
    expect(launches.persistent).toHaveBeenCalledExactlyOnceWith(
      "/test/profiles/work%2Fteam",
      expect.objectContaining({ chromiumSandbox: true, executablePath: "/test/chromium-launcher" }),
    );
    expect(release).toHaveBeenCalledTimes(2);
    expect(launches.mkdir).toHaveBeenCalledWith("/test/profiles/work%2Fteam", { recursive: true });
    await pool.close();
    expect(human.close).toHaveBeenCalledTimes(1);
  });

  it("clears a profile by closing its open context before deleting its storage", async () => {
    const human = makeContext();
    const browser = makeBrowser();
    launches.persistent.mockResolvedValue(human as unknown as BrowserContext);
    launches.launch.mockResolvedValue(browser as unknown as Browser);
    const onContextClose = vi.fn();
    const pool = new ServerBrowserContexts({ ...options(), onContextClose });
    const persistent = await pool.contextFor("work/team");
    const agent = await pool.contextFor("work/team", "agent");
    launches.rm.mockImplementationOnce(async () => {
      expect(human.close).toHaveBeenCalledTimes(1);
    });
    await pool.clearProfile("work/team");
    expect(onContextClose).toHaveBeenCalledExactlyOnceWith(persistent);
    expect(launches.rm).toHaveBeenCalledExactlyOnceWith("/test/profiles/work%2Fteam", {
      recursive: true,
      force: true,
    });
    expect(await pool.contextFor("work/team", "agent")).toBe(agent);
    expect(browser.created[0]?.close).not.toHaveBeenCalled();
    launches.persistent.mockResolvedValue(makeContext() as unknown as BrowserContext);
    expect(await pool.contextFor("work/team")).not.toBe(persistent);
    await pool.clearProfile("never-opened");
    expect(launches.rm).toHaveBeenLastCalledWith("/test/profiles/never-opened", {
      recursive: true,
      force: true,
    });
    await pool.close();
  });

  it("[control:sync-fix-52265] cancels a queued profile launch when closing during a clear", async () => {
    const configuration = options();
    const pool = new ServerBrowserContexts(configuration);
    const removing = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const order: string[] = [];
    launches.rm.mockImplementationOnce(async () => {
      started.resolve();
      await removing.promise;
      order.push("removed");
    });
    const clearing = pool.clearProfile("work-team");
    await started.promise;
    launches.persistent.mockRejectedValueOnce(new Error("Unexpected profile launch"));
    const reopening = pool.contextFor("work-team");
    const closing = pool.close().then(() => order.push("closed"));
    removing.resolve();
    await expect(reopening).rejects.toThrow("The preview browser is closed.");
    await Promise.all([clearing, closing]);
    expect(configuration.executable).not.toHaveBeenCalled();
    expect(launches.mkdir).not.toHaveBeenCalled();
    expect(launches.persistent).not.toHaveBeenCalled();
    expect(order).toEqual(["removed", "closed"]);
  });
  it("[control:b04-server-contexts] launches full Chrome with --headless=new and extension args only for persistent profiles with extensions, and restarts cleanly without wiping data", async () => {
    const first = makeContext();
    const second = makeContext();
    launches.persistent
      .mockResolvedValueOnce(first as unknown as BrowserContext)
      .mockResolvedValueOnce(second as unknown as BrowserContext);
    launches.launch.mockResolvedValue(makeBrowser() as unknown as Browser);
    const fullExecutable = vi.fn(async () => "/test/full-chrome");
    let enabledDirs: ReadonlyArray<string> = ["/test/ext/a", "/test/ext/b"];
    const base = options();
    const pool = new ServerBrowserContexts({
      ...base,
      fullExecutable,
      extensionsForProfile: async (profileId) => (profileId === "work" ? enabledDirs : []),
    });

    await pool.contextFor("work");
    expect(fullExecutable).toHaveBeenCalledTimes(1);
    expect(base.executable).not.toHaveBeenCalled();
    expect(launches.persistent).toHaveBeenLastCalledWith(
      "/test/profiles/work",
      expect.objectContaining({
        executablePath: "/test/full-chrome",
        headless: false,
        ignoreDefaultArgs: ["--enable-automation", "--disable-extensions"],
        args: expect.arrayContaining([
          "--headless=new",
          "--enable-unsafe-extension-debugging",
          "--disable-extensions-except=/test/ext/a,/test/ext/b",
          "--load-extension=/test/ext/a,/test/ext/b",
        ]),
      }),
    );
    const launchArgs = (launches.persistent.mock.calls.at(-1)?.[1]?.args ?? []) as string[];
    expect(launchArgs.some((arg) => arg.startsWith("--remote-debugging-port"))).toBe(false);

    await pool.contextFor("work", "agent");
    await pool.contextFor("incognito");
    expect(base.executable).toHaveBeenCalledTimes(1);

    enabledDirs = [];
    const restartEvents: string[] = [];
    first.close.mockImplementation(async () => {
      restartEvents.push("close");
    });
    await pool.restartProfile("work", {
      onBeforeClose: (context) => {
        expect(context).toBe(first);
        restartEvents.push("before-close");
      },
    });
    expect(restartEvents).toEqual(["before-close", "close"]);
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(launches.rm).not.toHaveBeenCalled();

    await pool.contextFor("work");
    expect(launches.persistent).toHaveBeenLastCalledWith(
      "/test/profiles/work",
      expect.objectContaining({
        executablePath: "/test/chromium",
        headless: true,
        ignoreDefaultArgs: ["--enable-automation"],
      }),
    );
    await pool.close();
  });

  it("preserves verified extension startup pages while closing blank startup pages before firing onPersistentContextCreated", async () => {
    const blankPage = {
      url: () => "about:blank",
      close: vi.fn(async () => {}),
    };
    const onboardingPage = {
      url: () => "chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/welcome.html",
      close: vi.fn(async () => {}),
    };
    const ctx = makeContext();
    const openPages = [blankPage, onboardingPage];
    blankPage.close.mockImplementation(async () => {
      const idx = openPages.indexOf(blankPage);
      if (idx >= 0) openPages.splice(idx, 1);
    });
    ctx.pages.mockImplementation(() => [...openPages] as never);
    launches.persistent.mockResolvedValueOnce(ctx as unknown as BrowserContext);

    const seenAtCreate: Array<string> = [];
    const pool = new ServerBrowserContexts({
      ...options(),
      fullExecutable: vi.fn(async () => "/test/full-chrome"),
      extensionsForProfile: async () => ["/test/ext/vault"],
      preserveStartupPage: (_profileId, page) => page.url().startsWith("chrome-extension://"),
      onPersistentContextCreated: (_profileId, context) => {
        for (const page of context.pages()) seenAtCreate.push(page.url());
      },
    });

    await pool.contextFor("work");
    expect(blankPage.close).toHaveBeenCalledTimes(1);
    expect(onboardingPage.close).not.toHaveBeenCalled();
    expect(seenAtCreate).toEqual([
      "chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/welcome.html",
    ]);
    await pool.close();
  });

  it("serializes clearProfile cleanup hooks before queued opens and awaits in-flight transitions on close", async () => {
    const first = makeContext();
    const second = makeContext();
    const closeGate = Promise.withResolvers<void>();
    first.close.mockImplementation(async () => closeGate.promise);
    launches.persistent
      .mockResolvedValueOnce(first as unknown as BrowserContext)
      .mockResolvedValueOnce(second as unknown as BrowserContext);

    const events: string[] = [];
    const pool = new ServerBrowserContexts({
      ...options(),
      extensionsForProfile: async () => {
        events.push("read-extensions");
        return [];
      },
    });
    await pool.contextFor("work");
    events.length = 0;

    const clearing = pool.clearProfile("work", {
      onBeforeReopen: async () => {
        events.push("clear-bindings");
      },
    });
    const reopening = pool.contextFor("work");
    const closingPool = pool.close();
    let poolClosed = false;
    void closingPool.then(() => {
      poolClosed = true;
    });
    await Promise.resolve();
    expect(poolClosed).toBe(false);

    closeGate.resolve();
    await Promise.allSettled([clearing, reopening, closingPool]);
    expect(events[0]).toBe("clear-bindings");
    expect(poolClosed).toBe(true);
  });

  it("does not emit an unhandled rejection when profile clear cleanup fails", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    const pool = new ServerBrowserContexts(options());
    try {
      await expect(
        pool.clearProfile("work", {
          onBeforeReopen: async () => {
            throw new Error("registry write failed");
          },
        }),
      ).rejects.toThrow("registry write failed");
      await new Promise<void>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.addEventListener(
          "message",
          () => {
            channel.port1.close();
            channel.port2.close();
            resolve();
          },
          { once: true },
        );
        channel.port1.start();
        channel.port2.postMessage(null);
      });
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await pool.close();
    }
  });

  it.each([undefined, "default"])(
    "never retries a failed %s launch with the sandbox disabled",
    async (profile) => {
      const launch = profile ? launches.persistent : launches.launch;
      launch.mockRejectedValue(new Error("sandbox unavailable"));
      const pool = new ServerBrowserContexts(options());
      await expect(pool.contextFor(profile ?? INCOGNITO_BROWSER_PROFILE_ID)).rejects.toThrow(
        "sandbox unavailable",
      );
      expect(launch).toHaveBeenCalledTimes(1);
      expect(
        profile ? launches.persistent.mock.calls[0]?.[1] : launches.launch.mock.calls[0]?.[0],
      ).toMatchObject({ chromiumSandbox: true });
      await pool.close();
    },
  );

  it("retries a failed startup on a later request with sandboxing still enabled", async () => {
    const browser = makeBrowser();
    launches.launch
      .mockRejectedValueOnce(new Error("executable unavailable"))
      .mockResolvedValue(browser as unknown as Browser);
    const pool = new ServerBrowserContexts(options());
    await expect(pool.contextFor("default", "agent")).rejects.toThrow("executable unavailable");
    await pool.contextFor("default", "agent");
    expect(launches.launch).toHaveBeenCalledTimes(2);
    expect(launches.launch).toHaveBeenLastCalledWith(
      expect.objectContaining({ chromiumSandbox: true }),
    );
    await pool.close();
  });

  it("uploads a file over 50 MB to a desktop tab, which shares the server's filesystem", async () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-desktop-upload-"));
    const userDataDir = NodePath.join(directory, "profile");
    const pool = new ServerBrowserContexts(options());
    try {
      // Chromium can write DevToolsActivePort after Playwright's launch resolves, so the port is chosen here.
      const reserved = NodeHttp.createServer();
      await new Promise<void>((resolve) => reserved.listen(0, "127.0.0.1", resolve));
      const address = reserved.address();
      if (typeof address !== "object" || address === null) {
        throw new Error("The reserved debugging port has no address.");
      }
      const { port } = address;
      await new Promise((resolve) => reserved.close(resolve));
      const desktop = await launchPersistentChromium(userDataDir, {
        headless: true,
        args: [`--remote-debugging-port=${port}`],
      });
      try {
        const { browser, page } = await pool.connectDesktopPage(`http://127.0.0.1:${port}`);
        try {
          const file = NodePath.join(directory, "large.bin");
          NodeFS.writeFileSync(file, "");
          NodeFS.truncateSync(file, 51 * 1024 * 1024);
          await page.setContent(`<input type="file">`);
          await page.locator("input").setInputFiles(file);
          expect(
            await page.$eval("input", (input) => {
              const files = "files" in input ? input.files : null;
              if (
                typeof files !== "object" ||
                files === null ||
                !("length" in files) ||
                typeof files.length !== "number"
              ) {
                throw new Error("Expected uploaded files in an input.");
              }
              return Array.from(files, (file: unknown) => {
                if (
                  typeof file !== "object" ||
                  file === null ||
                  !("name" in file) ||
                  !("size" in file)
                ) {
                  throw new Error("Expected a browser file.");
                }
                return { name: file.name, size: file.size };
              });
            }),
          ).toEqual([{ name: "large.bin", size: 51 * 1024 * 1024 }]);
        } finally {
          await browser.close();
        }
      } finally {
        await pool.close();
        await desktop.close();
      }
    } finally {
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });

  effectIt.live(
    "[control:preview-worker-identity] uses one preview browser identity through its service worker",
    () =>
      Effect.gen(function* () {
        const host = {
          platform: yield* HostProcess.Platform,
          arch: yield* HostProcess.Architecture,
        };
        yield* Effect.promise(async () => {
          const probe = await launchChromium();
          const version = probe.version();
          await probe.close();
          launches.launch.mockImplementation(
            (fixture: Parameters<BrowserType["launch"]>[0] = {}) => {
              const { executablePath: _fixturePath, ...options } = fixture;
              return launchChromium(options);
            },
          );
          const server = NodeHttp.createServer((request, response) => {
            if (request.url === "/worker.js") {
              response.writeHead(200, { "content-type": "text/javascript" }).end(
                `addEventListener("activate", (event) => event.waitUntil(clients.claim()));
               addEventListener("fetch", (event) => event.respondWith(fetch(event.request)));`,
              );
            } else if (request.url === "/identity") {
              response.end(request.headers["user-agent"] ?? "");
            } else {
              response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html>");
            }
          });
          await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", resolve);
          });
          const pool = new ServerBrowserContexts({
            ...options(),
            env: { ...process.env, COCODE_SERVER_BROWSER_SANDBOX: "0" },
            chrome: { version, platform: host.platform },
          });
          try {
            const address = server.address();
            if (!address || typeof address === "string") throw new Error("No fixture port.");
            const context = await pool.contextFor(INCOGNITO_BROWSER_PROFILE_ID);
            const page = await context.newPage();
            const cdp = await context.newCDPSession(page);
            await presentAsChrome(cdp, host);
            await page.goto(`http://127.0.0.1:${address.port}/`);
            const identities: unknown = await page.evaluate(`(async () => {
            const read = () => fetch("/identity").then((response) => response.text());
            const fromPage = await read();
            const controlled = new Promise((resolve) =>
              navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }),
            );
            await navigator.serviceWorker.register("/worker.js");
            await controlled;
            return [fromPage, await read()];
          })()`);
            const token = `Chrome/${version.split(".")[0]}.0.0.0`;
            expect(identities).toEqual([
              expect.stringContaining(token),
              expect.stringContaining(token),
            ]);
            if (Array.isArray(identities)) expect(identities[1]).toBe(identities[0]);
          } finally {
            await pool.close();
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
          }
        });
      }),
  );
});
