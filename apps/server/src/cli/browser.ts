import { AuthPreviewOperateScope } from "@cocode/contracts/auth";
import { ThreadId } from "@cocode/contracts/baseSchemas";
import { EnvironmentPreviewOpenUrl } from "@cocode/contracts/environmentHttp";
import type { BrowserLinkTarget } from "@cocode/contracts/settings";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Console from "effect/Console";
import { directoryCandidateNames } from "@cocode/shared/directoryEntries";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ExternalLauncher from "../process/externalLauncher.ts";
import { AGENT_THREAD_ENV } from "../preview/PortScanner.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import * as PreviewBrowserHost from "../preview/PreviewBrowserHost.ts";
import { resolveBaseDir } from "../os-jank.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import {
  authLocationFlags,
  baseDirFlag,
  type CliAuthLocationFlags,
  resolveCliAuthConfig,
} from "./config.ts";
import { resolveRootCliCommand } from "./invocation.ts";
import { serverClient } from "./runningServer.ts";
import { ThreadServerNotRunningError } from "./thread.ts";

export class BrowserSetupStepError extends Schema.TaggedError<BrowserSetupStepError>()(
  "BrowserSetupStepError",
  { step: Schema.String, detail: Schema.String },
) {
  override get message(): string {
    return `Could not ${this.step}: ${this.detail}`;
  }
}

const runStep = Effect.fn("browserSetup.runStep")(function* (
  step: string,
  command: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner
    .exitCode(
      ChildProcess.make(command, args, { stdin: "inherit", stdout: "inherit", stderr: "inherit" }),
    )
    .pipe(Effect.mapError((cause) => new BrowserSetupStepError({ step, detail: String(cause) })));
  if (exitCode !== 0) {
    return yield* new BrowserSetupStepError({ step, detail: `${command} exited with ${exitCode}` });
  }
});

/** Under sudo, an unspecified home uses the invoking user's ~/.cocode. */
const setupBaseDir = Effect.fn("browserSetup.baseDir")(function* (explicit: Option.Option<string>) {
  const env = yield* HostProcess.Environment;
  const raw = Option.getOrUndefined(explicit) ?? env.COCODE_HOME;
  if (raw !== undefined || env.SUDO_USER === undefined) return yield* resolveBaseDir(raw);
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const entry = yield* spawner
    .string(
      ChildProcess.make("getent", ["passwd", env.SUDO_USER], { stdin: "ignore", stderr: "ignore" }),
    )
    .pipe(Effect.orElseSucceed(() => ""));
  const home = entry.trim().split(":")[5];
  const path = yield* Path.Path;
  return home ? path.join(home, ".cocode") : yield* resolveBaseDir(undefined);
});

// One `apt-cache policy` call for every name: each call loads the whole package cache, which takes about a second.
const aptOffered = Effect.fn("browserSetup.aptOffered")(function* (names: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const policy = yield* spawner
    .string(
      ChildProcess.make("apt-cache", ["policy", ...names], {
        stdin: "ignore",
        stderr: "ignore",
        env: { LC_ALL: "C" },
        extendEnv: true,
      }),
    )
    .pipe(Effect.orElseSucceed(() => ""));
  const offered = new Set<string>();
  let current: string | undefined;
  for (const line of policy.split("\n")) {
    const header = /^(\S+?)(?::\S+)?:$/.exec(line);
    if (header) {
      current = header[1];
      continue;
    }
    const candidate = /^\s+Candidate:\s*(\S+)/.exec(line)?.[1];
    if (current !== undefined && candidate !== undefined && candidate !== "(none)") {
      offered.add(current);
    }
  }
  return offered;
});

const installedBinary = Effect.fn("browserSetup.installedBinary")(function* (
  baseDir: string,
  toolDir: string,
  executableName: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(baseDir, "tools", toolDir);
  if (toolDir === "chrome-headless-shell") {
    // Shared homes can retain an older release. Check the one the server launches first.
    const release = PreviewBrowser.previewBrowserRelease("linux", yield* HostProcess.Architecture);
    if (release) {
      const current = path.join(root, release.platform, release.version, executableName);
      if (yield* fs.exists(current).pipe(Effect.orElseSucceed(() => false)))
        return Option.some(current);
    }
  }
  for (const platform of yield* fs.readDirectoryEntries(root).pipe(
    Effect.map(directoryCandidateNames),
    Effect.orElseSucceed(() => []),
  )) {
    for (const version of yield* fs.readDirectoryEntries(path.join(root, platform)).pipe(
      Effect.map(directoryCandidateNames),
      Effect.orElseSucceed(() => []),
    )) {
      const executable = path.join(root, platform, version, executableName);
      if (yield* fs.exists(executable).pipe(Effect.orElseSucceed(() => false))) {
        return Option.some(executable);
      }
    }
  }
  return Option.none<string>();
});

const installedBrowser = (baseDir: string) =>
  installedBinary(baseDir, "chrome-headless-shell", "chrome-headless-shell");

const installedFullChrome = (baseDir: string) => installedBinary(baseDir, "chrome", "chrome");

/**
 * Chrome starts without fonts, but pages then render no text. Without
 * fontconfig there is no `fc-match` at all, which counts as no font.
 */
const fontAvailable = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const font = yield* spawner
    .string(
      ChildProcess.make("fc-match", ["--format=%{file}", "sans-serif"], {
        stdin: "ignore",
        stderr: "ignore",
      }),
    )
    .pipe(
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed(() => ""),
    );
  return font.trim() !== "";
}).pipe(Effect.withSpan("browserSetup.fontAvailable"));

const FONT_PACKAGES = ["fontconfig", "fonts-liberation"];
const SANDBOX_UNVERIFIED =
  "Could not verify Chrome's sandbox. Try opening a browser tab as the CoCode server user.";

// A profile on disk (even one loaded in a guest) doesn't prove the host permits Chrome's sandbox.
const checkSandbox = Effect.fn("browserSetup.checkSandbox")(function* (
  executable: string,
  sudoUser: string | undefined,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const args = ["--headless", "--dump-dom", "about:blank"];
  const child = yield* spawner.spawn(
    ChildProcess.make(
      sudoUser ? "runuser" : executable,
      sudoUser ? ["-u", sudoUser, "--", executable, ...args] : args,
      { stdin: "ignore", forceKillAfter: "2 seconds" },
    ),
  );
  const output = yield* child.all.pipe(Stream.decodeText(), Stream.mkString);
  if (output.includes(PreviewBrowserHost.NO_SANDBOX_SIGNATURE)) {
    return new PreviewBrowserHost.PreviewBrowserSandboxError({}).message;
  }
  const status = yield* child.exitStatus;
  return status._tag === "Exited" && status.code === 0
    ? "This host is ready for CoCode's browser."
    : SANDBOX_UNVERIFIED;
});

const extensionsFlag = Flag.Boolean("extensions").pipe(
  Flag.withDescription(
    "Also set up the AppArmor profile and shared libraries for full Chrome (required for server browser extensions).",
  ),
  Flag.withDefault(false),
);

const browserSetupCommand = Command.make("setup", {
  baseDir: baseDirFlag,
  extensions: extensionsFlag,
}).pipe(
  Command.withDescription(
    "Set up this Linux host for CoCode's browser: allow Chrome's sandbox and install its libraries and fonts.",
  ),
  Command.withHandler(({ baseDir, extensions }) =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "linux") {
        return yield* Console.log("Nothing to set up: CoCode's browser runs as is on this system.");
      }
      const fs = yield* FileSystem.FileSystem;
      const isRoot = (yield* HostProcess.UserId) === 0;
      const env = yield* HostProcess.Environment;
      const baseDirPath = yield* setupBaseDir(baseDir);
      const browser = yield* installedBrowser(baseDirPath);
      const fullChrome = yield* installedFullChrome(baseDirPath);
      const includeFullChrome = extensions || Option.isSome(fullChrome);
      // sudo resets the environment, so a chosen home has to be on the command line.
      const setupCommand = yield* resolveRootCliCommand(PreviewBrowserHost.SETUP_SUBCOMMAND, [
        ...(Option.isSome(baseDir) || env.COCODE_HOME !== undefined
          ? ["--base-dir", baseDirPath]
          : []),
        ...(includeFullChrome ? ["--extensions"] : []),
      ]);
      // Root, unless sudo came from another user, is likely the server's own account.
      const sudoUser = isRoot && env.SUDO_USER !== "root" ? env.SUDO_USER : undefined;
      const sandboxDisabled = PreviewBrowserHost.sandboxDisabled(env);
      // The kernel can lack a profile that is on disk, as on a host restored from an image,
      // and only root can read the loaded list, so root reloads it on every run.
      const restricted = yield* PreviewBrowserHost.usernsRestricted;
      const needsProfile = isRoot ? restricted : yield* PreviewBrowserHost.sandboxBlocked;
      const needsFullChromeProfile = includeFullChrome
        ? isRoot
          ? restricted
          : yield* PreviewBrowserHost.fullChromeSandboxBlocked
        : false;
      const missingShell = Option.isSome(browser)
        ? yield* PreviewBrowserHost.missingLibraries(browser.value)
        : [];
      const missingFull = Option.isSome(fullChrome)
        ? yield* PreviewBrowserHost.missingLibraries(fullChrome.value)
        : [];
      const missing = [...new Set([...missingShell, ...missingFull])];
      const needsFonts = !(yield* fontAvailable);
      const hasApt = yield* fs.exists("/usr/bin/apt-get").pipe(Effect.orElseSucceed(() => false));

      if (!isRoot && (needsProfile || needsFullChromeProfile || missing.length > 0 || needsFonts)) {
        if (needsProfile) {
          yield* Console.log(
            `This host blocks the sandbox CoCode's browser runs in. Setup installs an AppArmor profile at ${PreviewBrowserHost.APPARMOR_PROFILE_PATH} that allows it.`,
          );
        }
        if (needsFullChromeProfile) {
          yield* Console.log(
            `This host blocks the sandbox for CoCode's full Chrome browser (used for extensions). Setup installs an AppArmor profile at ${PreviewBrowserHost.FULL_CHROME_APPARMOR_PROFILE_PATH} that allows it.`,
          );
        }
        if (missing.length > 0) {
          yield* Console.log(
            `CoCode's browser is missing ${missing.join(", ")}; setup installs them.`,
          );
        }
        if (needsFonts) {
          yield* Console.log(
            "CoCode's browser needs fontconfig and system fonts; setup installs them.",
          );
        }
        return yield* Console.log(`\nThis needs root. Run:\n\n  ${setupCommand}\n`);
      }

      const installAppArmorProfile = Effect.fn("browserSetup.installAppArmorProfile")(function* (
        profilePath: string,
        profileBody: string,
      ) {
        // An existing profile may carry an administrator's edits, so it is reloaded as is.
        const profileOnDisk = yield* fs.exists(profilePath).pipe(Effect.orElseSucceed(() => false));
        if (!profileOnDisk) {
          yield* fs.writeFileString(profilePath, profileBody).pipe(
            Effect.mapError(
              (cause) =>
                new BrowserSetupStepError({
                  step: `write ${profilePath}`,
                  detail: `Filesystem error (${cause.reason._tag}).`,
                }),
            ),
          );
        }
        yield* runStep("load the AppArmor profile", "apparmor_parser", ["-r", profilePath]);
        yield* Console.log(
          `${profileOnDisk ? "Reloaded" : "Wrote and loaded"} the AppArmor profile at ${profilePath}.`,
        );
      });

      if (needsProfile) {
        yield* installAppArmorProfile(
          PreviewBrowserHost.APPARMOR_PROFILE_PATH,
          PreviewBrowserHost.APPARMOR_PROFILE,
        );
      }

      if (needsFullChromeProfile) {
        yield* installAppArmorProfile(
          PreviewBrowserHost.FULL_CHROME_APPARMOR_PROFILE_PATH,
          PreviewBrowserHost.FULL_CHROME_APPARMOR_PROFILE,
        );
      }

      if ((missing.length > 0 || needsFonts) && !hasApt) {
        if (missing.length > 0) {
          yield* Console.log(
            `CoCode's browser is missing ${missing.join(", ")}. Install them with your package manager, then run this again.`,
          );
        }
        if (needsFonts) {
          yield* Console.log(
            "CoCode's browser needs fontconfig and system fonts. Install them with your package manager, then run this again.",
          );
        }
        return;
      }
      if (missing.length > 0 || needsFonts) {
        yield* runStep("refresh the package lists", "apt-get", ["update"]);
      }

      if (missing.length > 0) {
        const candidatePackages = includeFullChrome
          ? [
              ...PreviewBrowserHost.DEBIAN_PACKAGES,
              ...PreviewBrowserHost.FULL_CHROME_EXTRA_DEBIAN_PACKAGES,
            ]
          : PreviewBrowserHost.DEBIAN_PACKAGES;
        const offered = yield* aptOffered(
          candidatePackages.filter((names) => names.length > 1).flat(),
        );
        const packages = candidatePackages.map(
          (names) => names.find((name) => offered.has(name)) ?? names[0]!,
        );
        yield* runStep("install the browser's libraries", "apt-get", [
          "install",
          "-y",
          "--no-install-recommends",
          ...packages,
        ]);
        yield* Console.log("Installed the browser's libraries.");
      }

      if (needsFonts) {
        yield* runStep("install the browser's fonts", "apt-get", [
          "install",
          "-y",
          "--no-install-recommends",
          ...FONT_PACKAGES,
        ]);
        if (!(yield* fontAvailable)) {
          return yield* Console.log(
            "Font packages are installed, but Fontconfig still finds no system font. Check its configuration and run setup again.",
          );
        }
        yield* Console.log(
          "Installed the browser's fonts. Restart the CoCode server if browser tabs were already open.",
        );
      }

      if (isRoot && !sudoUser && !sandboxDisabled) {
        return yield* Console.log(new PreviewBrowserHost.PreviewBrowserRootError().message);
      }
      if (Option.isNone(browser)) {
        return yield* Console.log(
          "CoCode's browser installs on first use. If it then reports missing libraries, run this again.",
        );
      }
      if (sandboxDisabled) {
        return yield* Console.log("Chrome's sandbox is disabled in this environment.");
      }
      const result = yield* checkSandbox(browser.value, sudoUser).pipe(
        Effect.scoped,
        Effect.timeout("15 seconds"),
        Effect.orElseSucceed(() => SANDBOX_UNVERIFIED),
      );
      yield* Console.log(result);
    }),
  ),
);

const isPreviewOpenUrl = Schema.is(EnvironmentPreviewOpenUrl);
// Past this the server may still open the page, so the fallback can show it twice.
const OPEN_IN_THREAD_TIMEOUT = "30 seconds";

/**
 * Opens `url` in the browser of the thread whose terminal runs this command. A page CoCode's browser
 * can't take, a server that answers `"system"`, or a failure to reach it goes to this host's
 * browser. No path can confirm a page is shown, so it always prints the URL and succeeds.
 */
export const openBrowserUrl = Effect.fn("cli.browser.open")(function* <E1, R1, E2, R2>(input: {
  readonly url: string;
  readonly openInThread: (
    threadId: ThreadId,
    url: string,
  ) => Effect.Effect<BrowserLinkTarget, E1, R1>;
  readonly openOnHost: (url: string) => Effect.Effect<void, E2, R2>;
}) {
  const env = yield* HostProcess.Environment;
  const threadId = env[AGENT_THREAD_ENV]?.trim();
  if (threadId && isPreviewOpenUrl(input.url)) {
    const opened = yield* Effect.exit(input.openInThread(ThreadId.make(threadId), input.url));
    if (Exit.isSuccess(opened) && opened.value === "app") {
      return yield* Console.error(
        `Opened in CoCode's browser. If the page does not load, use this URL: ${input.url}`,
      );
    }
  }
  // xdg-open hands URLs to $BROWSER, which is this command.
  const hostEnv = Object.fromEntries(
    Object.entries(env).filter(([key]) => key.toUpperCase() !== "BROWSER"),
  );
  const launched = yield* Effect.exit(
    input.openOnHost(input.url).pipe(Effect.provideService(HostProcess.Environment, hostEnv)),
  );
  yield* Console.error(
    Exit.isSuccess(launched)
      ? `Opened in this host's default browser. If no page opens, use this URL: ${input.url}`
      : `No browser could open the page. Use this URL: ${input.url}`,
  );
});

const openInThread = Effect.fn("cli.browser.openInThread")(function* (
  flags: CliAuthLocationFlags,
  threadId: ThreadId,
  url: string,
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, {
    quietLogs: true,
    prepareDirectories: false,
  });
  // Checked before the auth layer starts: that layer creates state, and no server means no state to use.
  const runtimeState = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath).pipe(
    Effect.provideService(References.MinimumLogLevel, "Error"),
  );
  if (Option.isNone(runtimeState)) {
    return yield* new ThreadServerNotRunningError({ baseDir: config.baseDir });
  }
  return yield* Effect.gen(function* () {
    const client = yield* serverClient(runtimeState.value.origin, [AuthPreviewOperateScope]);
    const { target } = yield* client.preview.open({ headers: {}, payload: { threadId, url } });
    return target;
  }).pipe(
    Effect.timeout(OPEN_IN_THREAD_TIMEOUT),
    Effect.scoped,
    Effect.provideService(References.MinimumLogLevel, "Error"),
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, "Error")),
      ),
    ),
  );
});

const browserOpenCommand = Command.make("open", {
  ...authLocationFlags,
  url: Argument.String("url").pipe(Argument.withDescription("The page to open.")),
}).pipe(
  Command.withDescription(
    "Open a URL in the browser of the thread whose terminal runs this, or else in this host's browser.",
  ),
  Command.withHandler(({ url, ...flags }) =>
    Effect.gen(function* () {
      const launcher = yield* ExternalLauncher.ExternalLauncher;
      yield* openBrowserUrl({
        url,
        openInThread: (threadId, target) => openInThread(flags, threadId, target),
        openOnHost: launcher.launchBrowser,
      });
    }).pipe(Effect.provide(ExternalLauncher.layer)),
  ),
);

export const browserCommand = Command.make("browser").pipe(
  Command.withDescription("Open pages in CoCode's browser and set it up on this host."),
  Command.withSubcommands([browserSetupCommand, browserOpenCommand]),
);
