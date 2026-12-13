import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@cocode/shared/HostProcess";

import { makeAntigravityUsageProbe } from "./antigravityUsageLimits.ts";

const USAGE_OUTPUT = {
  conversation_id: "",
  status: "SUCCESS",
  response: "",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.4327886402606964,
              reset_time: "2026-12-08T06:54:52Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-12-02T20:37:12Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
};

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

interface ProbeInput {
  readonly script: string;
  readonly version?: string | null;
  readonly signedIn?: boolean;
}

const setupProbe = Effect.fn("setupProbe")(function* (input: ProbeInput) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-agy-usage-" });
  const profileDirectory = path.join(root, "profile");
  if (input.signedIn !== false) {
    yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"), { recursive: true });
    yield* fs.writeFileString(
      path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
      "instance-token",
    );
  }
  const executablePath = path.join(root, "agy");
  yield* fs.writeFileString(executablePath, `#!/bin/sh\n${input.script}\n`);
  yield* fs.chmod(executablePath, 0o755);
  const usage = yield* makeAntigravityUsageProbe({
    profileDirectory,
    authMethod: "oauth-personal",
    environment: { PATH: "/usr/bin:/bin" },
    executable: Effect.succeed({
      executablePath,
      version: input.version === undefined ? "1.5.22" : input.version,
    }),
  });
  const usageHome = path.join(profileDirectory, "usage-home");
  const usageTokenPath = path.join(
    usageHome,
    ".gemini",
    "antigravity-cli",
    "antigravity-oauth-token",
  );
  return { usage, usageHome, usageTokenPath };
});

const probeWith = Effect.fn("probeWith")(function* (input: ProbeInput) {
  const { usage } = yield* setupProbe(input);
  return yield* usage.probe;
});

describe("Antigravity usage limits", () => {
  it.layer(NodeServices.layer)((it) => {
    it.effect(
      "[control:post-140-antigravity-quota] reads `agy usage --json` with the instance's sign-in",
      () =>
        Effect.gen(function* () {
          if (yield* HostProcess.isWindows) return;
          const limits = yield* probeWith({
            script: [
              `[ "$1 $2" = "usage --json" ] || exit 9`,
              `[ "$(cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token")" = instance-token ] || exit 8`,
              `printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
            ].join("\n"),
          });
          expect(limits.unavailable).toBeUndefined();
          expect(limits.windows).toEqual([
            {
              id: "gemini-5h",
              kind: "session",
              label: "Gemini Models · 5-hour",
              usedPercent: 100,
              resetsAt: "2026-12-02T20:37:12.000Z",
              windowDurationMins: 300,
            },
            {
              id: "gemini-weekly",
              kind: "weekly",
              label: "Gemini Models · Weekly",
              usedPercent: expect.closeTo(56.72, 2),
              resetsAt: "2026-12-08T06:54:52.000Z",
              windowDurationMins: 10080,
            },
            {
              id: "3p-5h",
              kind: "session",
              label: "Claude and GPT models · 5-hour",
              usedPercent: 0,
              windowDurationMins: 300,
            },
          ]);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "[control:sync-fix-49811-server] groups Gemini 5-hour and weekly ahead of Claude and GPT windows",
      () =>
        Effect.gen(function* () {
          if (yield* HostProcess.isWindows) return;
          const payload = {
            ...USAGE_OUTPUT,
            command: {
              ...USAGE_OUTPUT.command,
              data: {
                groups: [
                  {
                    name: "Claude and GPT models",
                    buckets: [
                      {
                        id: "3p-weekly",
                        name: "Weekly Limit Remaining",
                        window: "weekly",
                        remaining_fraction: 0.6,
                        reset_time: "2026-12-08T06:54:52Z",
                      },
                      {
                        id: "3p-5h",
                        name: "Five Hour Limit Remaining",
                        window: "5h",
                        remaining_fraction: 0.9,
                        reset_time: "2026-12-02T20:37:12Z",
                      },
                    ],
                  },
                  USAGE_OUTPUT.command.data.groups[0],
                ],
              },
            },
          };
          const limits = yield* probeWith({
            script: `printf '%s' ${shellQuote(JSON.stringify(payload))}`,
          });
          expect(limits.windows.map((window) => [window.id, window.label])).toEqual([
            ["gemini-5h", "Gemini Models · 5-hour"],
            ["gemini-weekly", "Gemini Models · Weekly"],
            ["3p-5h", "Claude and GPT models · 5-hour"],
            ["3p-weekly", "Claude and GPT models · Weekly"],
          ]);
        }).pipe(Effect.scoped),
    );

    it.effect.each([
      {
        name: "a runtime older than 1.5.22",
        version: "1.5.21",
        script: "exit 9",
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "an unversioned runtime without the subcommand",
        version: null,
        script: `echo 'Error: unexpected argument "usage".' >&2; exit 1`,
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "a signed-out CLI",
        script: "echo 'Error: Please sign in to view account usage.' >&2; exit 1",
        expected: { reason: "unsupported", message: expect.stringContaining("Sign in") },
      },
      {
        name: "a failed read",
        script: "echo 'Error: network unreachable' >&2; exit 1",
        expected: { reason: "probeFailed" },
      },
      {
        name: "an unexpected payload",
        script: `echo '{"status":"SUCCESS","command":{"name":"usage","data":{}}}'`,
        expected: { reason: "probeFailed" },
      },
    ])("reports $name as unavailable", ({ script, version, expected }) =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const limits = yield* probeWith({ script, ...(version === undefined ? {} : { version }) });
        expect(limits.windows).toEqual([]);
        expect(limits.unavailable).toMatchObject(expected);
      }).pipe(Effect.scoped),
    );

    it.effect(
      "[control:sync-fix-53053-email] reads only the signed-in browser account address",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const profileDirectory = yield* fs.makeTempDirectoryScoped({
            prefix: "cocode-agy-email-",
          });
          const probe = (authMethod: "oauth-personal" | "oauth-business" | "gemini-api-key") =>
            makeAntigravityUsageProbe({
              profileDirectory,
              authMethod,
              environment: { PATH: "/usr/bin:/bin" },
              executable: Effect.die("unexpected usage process"),
            });
          const personal = yield* probe("oauth-personal");
          const enterprise = yield* probe("oauth-business");
          const apiKey = yield* probe("gemini-api-key");
          const directory = path.join(profileDirectory, "antigravity-acp");
          const file = path.join(directory, "antigravity-oauth-token");
          yield* fs.makeDirectory(directory);
          yield* fs.writeFileString(
            file,
            JSON.stringify({ id_token_email: " person@example.com " }),
          );
          expect(yield* personal.accountEmail).toBe("person@example.com");
          expect(yield* enterprise.accountEmail).toBe("person@example.com");
          expect(yield* apiKey.accountEmail).toBeUndefined();
          for (const invalid of ["{", '{"id_token_email":"  "}', '{"id_token_email":42}']) {
            yield* fs.writeFileString(file, invalid);
            expect(yield* personal.accountEmail).toBeUndefined();
          }
          yield* fs.remove(file);
          expect(yield* personal.accountEmail).toBeUndefined();
        }).pipe(Effect.scoped),
    );

    it.effect(
      "[control:post-140-antigravity-missing-sign-in] asks for sign-in without running agy when the instance has no token",
      () =>
        Effect.gen(function* () {
          if (yield* HostProcess.isWindows) return;
          const limits = yield* probeWith({ script: "exit 9", signedIn: false });
          expect(limits.unavailable).toEqual({
            reason: "unsupported",
            message: "Sign in with Google to see Antigravity limits.",
          });
        }).pipe(Effect.scoped),
    );

    const SEE_TOKEN = `cp "$HOME/.gemini/antigravity-cli/antigravity-oauth-token" "$HOME/seen-token"`;
    it.effect.each([
      {
        name: "a successful read",
        script: `${SEE_TOKEN}\nprintf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
      },
      { name: "a failed read", script: `${SEE_TOKEN}\nexit 1` },
    ])("removes the lent sign-in after $name", ({ script }) =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { usage, usageHome, usageTokenPath } = yield* setupProbe({ script });
        yield* usage.probe;
        expect(yield* fs.readFileString(path.join(usageHome, "seen-token"))).toBe("instance-token");
        expect(yield* fs.exists(usageTokenPath)).toBe(false);
      }).pipe(Effect.scoped),
    );

    it.effect("removes the lent sign-in when setting its file permissions fails", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        let stagedToken: string | undefined;
        const { usage, usageTokenPath } = yield* setupProbe({ script: "exit 9" }).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            chmod: (file, mode) => {
              if (mode !== 0o600) return fs.chmod(file, mode);
              return Effect.gen(function* () {
                stagedToken = yield* fs.readFileString(file);
                yield* fs.chmod(path.join(file, "missing"), mode);
              });
            },
          }),
        );
        const limits = yield* usage.probe;
        expect(limits.unavailable?.reason).toBe("probeFailed");
        expect(stagedToken).toBe("instance-token");
        expect(yield* fs.exists(usageTokenPath)).toBe(false);
      }).pipe(Effect.scoped),
    );
  });
});
