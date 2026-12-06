# Dependency pins

> For maintainers. Using CoCode? See [docs/user](../user/).

The root `package.json` holds the workspace catalog, the overrides, the patches and the trusted
dependencies. JSON holds no comments, so this page keeps the reason for each pin that has one.
Change a pin and its reason together. `bunfig.toml` keeps its reasons as TOML comments, and the
allowed peer mismatches keep theirs in [`scripts/commit-checks.ts`](../../scripts/commit-checks.ts).
[ADR 0038](../adr/0038-cocode-installs-with-bun-while-upstream-stays-on-pnpm.md) records why
CoCode installs with Bun.

## Rules for many entries

- Each patched package has an exact override, also when it is a transitive dependency. Lockfile-free
  release installs then cannot drift past the patch. Change the override with its
  `patchedDependencies` entry.
- An override to `file:./patches/empty-package` removes a dependency edge. Bun does not support the
  `"-"` override value.
- `trustedDependencies` lists each package whose install script runs. Every other package stays
  blocked.
- `minimumReleaseAgeExcludes` in `bunfig.toml` names exact versions. Remove an exception when
  `bun.lock` no longer resolves its version.
- A fork tarball under `apps/mobile/deps` or `apps/web/deps` never gets a patch. Change the fork,
  as the README beside the tarball says.

## Catalog

- `@distilled.cloud/cloudflare`: must match the version that `alchemy` depends on. The relay
  overrides its Cloudflare retry policy through this package's `Retry` service.
- Markdown pipeline (`mdast-util-directive`, `micromark-extension-directive`, `micromark-util-*`,
  `rehype-raw`, `rehype-sanitize`, `remark-*`, `unified`): the server counts find matches with the
  same parser that the web renders with, so both must resolve to one version.

## Overrides

- `@alchemy.run/sigil>react`, `>react-reconciler`, `>scheduler` (empty stub): Alchemy's Ink fork
  declares React as a hard dependency. The relay only reaches its terminal-capability helpers and
  never imports the TUI, so the extra React copy is install weight only.
- `@anthropic-ai/claude-agent-sdk>@anthropic-ai/claude-agent-sdk-<platform>` (empty stubs): the SDK
  always receives the user's Claude executable, so CoCode never runs its bundled binaries.
- `@effect/vitest>vitest` (empty stub): the `@effect/vitest` patch imports `vite-plus/test`. The
  `@effect/vitest` package extension adds `vite-plus` with an exact version, because Bun ignores a
  `catalog:` value in `packageExtensions`. Keep that version equal to the catalog entry.
- `@exodus/bytes>@noble/hashes`: keeps the optional peer of jsdom consistent, so Vite+ has one
  test-runner instance.
- `@opencode/protocol>effect`, `@opencode/schema>effect`: OpenCode 2's protocol and schema packages
  hard-pin an exact Effect version, and their schemas fail to decode under a second Effect copy. The
  `effect` override already collapses them. These entries name the edge so it stays pinned on its
  own.
- `@react-native/metro-config`: `react-native-worklets` peers on any version, so a fresh resolve
  takes the newest one. The CLI plugin of React Native wants exactly its own. Move it with
  `react-native`.
- `@react-navigation/core`: earlier React Navigation declarations create a circular type alias in
  TypeScript 7. Move it with `@react-navigation/native`. A core older than the one it requires
  crashes every native stack at launch.
- `@tailwindcss/node`, `@tailwindcss/oxide`, `@tailwindcss/vite`, `tailwindcss`, `lightningcss`:
  keep one copy of these native-binary packages. `lightningcss` ships 11 platform binaries for each
  version, and the `tailwindcss` `^4` ranges of the workspaces drift into two 4.3.x copies of the
  family.
- `@types/ws@^8`, `undici@^8`, `ws@^8`: ranges from `@effect/platform-node`, jsdom, unifont, Expo
  and libsql otherwise settle on two patch releases of each major. Older majors stay as they are.
- `@vercel/config>zod`: zod 3 has a high advisory
  ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)) that only 4.6.6 fixes.
  `@vercel/config` only builds a `z.object` of `z.string().regex()` and calls `parse`, which zod 4
  keeps unchanged.
- `@vercel/routing-utils>path-to-regexp`: `@vercel/routing-utils` pins exactly 6.1.0, which has a
  ReDoS advisory ([GHSA-9wv6-86v2-598j](https://github.com/advisories/GHSA-9wv6-86v2-598j)).
- `dbus-next>usocket` (empty stub): the `dbus-next` patch drops `usocket` from the package. The
  install still resolves from the registry manifest, so the edge needs a cut here too.
- `electron-webauthn>@electron-webauthn/macos`, `@electron-webauthn/macos>objc-js`: the desktop app
  installs these without a lockfile when it packages them. The pin holds the native passkey code
  that runs in its main process.
- `react-native-pdf-jsi`: 6.1.1 cannot build Android. It downloads PDFium from a release asset that
  its project never published.
- `react-native-screens` (the fork tarball in `apps/mobile/deps`): a cold Bun install reads the
  hoisted tarball path from the repo root, so a `file:deps/...` spec in `apps/mobile` fails with
  ENOENT. The override names the root-relative path, and `apps/mobile` names the fork version.
- `remark-math>micromark-extension-math`: resolves below `remark-math`, so Vite, Metro and Node use
  the same tokenizer.

## Patches

- `@cursor/sdk`: local agents expose `agent.resume()` (the protocol's `ResumeAction`) and report
  startup progress. They also offer background shells to the host and refresh a cached model list
  on a miss.
- `@effect/platform-node-shared`: the spawner takes an injected spawn function, and uses it for
  `taskkill`, so Windows launches can run on worker threads
  ([SpawnWorker.ts](../../apps/server/src/process/SpawnWorker.ts)).
- `@exodus/bytes`: the GB18030 `TextDecoder` polyfill of mobile imports these typings. Without the
  patch, their unused Node reference gives the React Native program the Node globals.
- `@expo/ui`: on Android, a Material bottom sheet no longer picks an `RNHostView` without a
  scrolling descendant as its scroll target. The buttons of an app bar are such a host. Sheet
  content can otherwise sit below its header.
- `@muse-code/sdk`: observes the exit of the owned host apart from descendants that keep its stdio.
- `@pierre/diffs` makes these changes:
  - It exports the dependency-light subpaths that mobile and the web diff parser import.
  - It re-measures editor carets when the code font changes.
  - It stops the find bar from taking focus back from the file.
  - It keeps drag selections across virtualized scroll renders.
- `@vitest/browser`: on a busy runner, the first tester socket of a browser test can close before
  it opens. The reconnect opens, but the tester keeps waiting on the dead attempt and fails after
  60 s ([vitest#10166](https://github.com/vitest-dev/vitest/issues/10166)).
- `@zip.js/zip.js`: Hermes cannot parse the computed import for optional external codecs. The
  built-in ZIP codecs still work.
- `alchemy`: a failed `Artifacts.cached` effect hangs every later caller
  ([alchemy#2981](https://github.com/alchemy-run/alchemy/issues/2981)).
- `dbus-next`: see [Linux window capture](./linux-snap-shot.md#module-boundaries).
- `effect`: adds the MCP Events extension (SEP-3415) on `effect/ai` until Effect ships it.
- `electron-updater`: Electron `net` requests never emit `"socket"`, so the upstream idle timeout
  never fires and a stalled update download hangs forever.
- `expo-file-system`: on iOS, runs `FileSystemUploadTask.start` on the main queue and locks the task
  and its cancellation state.
- `expo-modules-core`: on Android, a Compose host can request layout in a mount, as the app bar of
  a new screen does. That host then gets its layout before the frame draws, not a frame later.
- `react-native-reanimated`: Screens v5 stack, split and tab screens leave at once, like legacy
  screens. Exiting animations inside one otherwise hold its removal for a later mount, after its
  stack has moved on.
- `react-native-webview`: on Android, a nested WebView hands a vertical drag to its scrolling parent
  at the edge of the page.
- `react-native-worklets`: on iOS, the display link of the frame queue keeps running through a few
  idle frames. Mappers that scroll events feed then no longer toggle it every vsync and halve
  ProMotion scrolling to 30 Hz.

## Install scripts

- `@sentry/cli` (trusted): its binary uploads source maps and dSYMs.
- `electron` (blocked): it has no install script since Electron 44. `ensure:electron` runs
  `install.js`.
- `koffi` (blocked): it ships prebuilds. Its host-architecture probe triggers source builds during
  cross-packaging.
- `objc-js` (blocked): it ships N-API prebuilds. Its install script only rebuilds from source.
