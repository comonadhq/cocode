import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@cocode/shared/HostProcess";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopNativeMessaging from "./DesktopNativeMessaging.ts";

const EXT_ID = "aeblfdkhhhdcdjpifhhbdiojplfjncoa";
const EXT_ORIGIN = `chrome-extension://${EXT_ID}/`;

describe("DesktopNativeMessaging helpers", () => {
  it("validates reverse-DNS native messaging host names strictly", () => {
    expect(
      DesktopNativeMessaging.isValidNativeMessagingHostName("com.onepassword.onepassword7"),
    ).toBe(true);
    expect(DesktopNativeMessaging.isValidNativeMessagingHostName("com.example.host_1")).toBe(true);
    expect(DesktopNativeMessaging.isValidNativeMessagingHostName("")).toBe(false);
    expect(DesktopNativeMessaging.isValidNativeMessagingHostName("Com.Upper.Host")).toBe(false);
    expect(DesktopNativeMessaging.isValidNativeMessagingHostName("../escape")).toBe(false);
    expect(DesktopNativeMessaging.isValidNativeMessagingHostName("com..double")).toBe(false);
    expect(DesktopNativeMessaging.isValidNativeMessagingHostName("com.with space")).toBe(false);
    expect(DesktopNativeMessaging.isValidNativeMessagingHostName("a".repeat(256))).toBe(false);
  });

  it("frames and decodes 4-byte LE JSON messages across fragmented chunks and rejects invalid frames", () => {
    const received: Array<unknown> = [];
    const errors: Array<string> = [];
    const decoder = DesktopNativeMessaging.createNativeMessagingFrameDecoder(
      (msg) => received.push(msg),
      (err) => errors.push(err),
    );

    const f1 = DesktopNativeMessaging.encodeNativeMessagingFrame({ hello: "world", n: 1 });
    const f2 = DesktopNativeMessaging.encodeNativeMessagingFrame({ ok: true });
    const combined = Buffer.concat([f1, f2]);
    // Feed in tiny 2-byte slices to test header and body reassembly.
    for (let offset = 0; offset < combined.byteLength; offset += 2) {
      decoder.push(combined.subarray(offset, offset + 2));
    }
    expect(received).toEqual([{ hello: "world", n: 1 }, { ok: true }]);
    expect(errors).toEqual([]);

    const oversizedErrors: Array<string> = [];
    const oversizedDecoder = DesktopNativeMessaging.createNativeMessagingFrameDecoder(
      () => {},
      (err) => oversizedErrors.push(err),
    );
    const badHeader = Buffer.alloc(4);
    badHeader.writeUInt32LE(DesktopNativeMessaging.NATIVE_MESSAGING_MAX_MESSAGE_BYTES + 1, 0);
    oversizedDecoder.push(badHeader);
    expect(oversizedErrors[0]).toContain("invalid frame length");

    expect(() =>
      DesktopNativeMessaging.encodeNativeMessagingFrame({
        blob: "x".repeat(DesktopNativeMessaging.NATIVE_MESSAGING_MAX_MESSAGE_BYTES + 10),
      }),
    ).toThrow(/limit/);
  });
});

it.layer(NodeServices.layer)("DesktopNativeMessaging service", (it) => {
  it.effect(
    "validates manifests, exchanges 4-byte LE stdio frames, tracks activity, and kills child hosts on stop",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const platform = yield* HostProcess.Platform;
        const execPath = yield* HostProcess.ExecutablePath;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-nm-test-" });
        const hostsDir = path.join(tempDir, "hosts");
        yield* fs.makeDirectory(hostsDir, { recursive: true });

        // Executable Node echo host using 4-byte LE framing.
        const hostScript = path.join(tempDir, "echo-host.mjs");
        yield* fs.writeFileString(
          hostScript,
          `#!${execPath}
let buf = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.byteLength >= 4) {
    const len = buf.readUInt32LE(0);
    if (buf.byteLength < 4 + len) return;
    const body = buf.subarray(4, 4 + len).toString("utf8");
    buf = buf.subarray(4 + len);
    const parsed = JSON.parse(body);
    const reply = Buffer.from(JSON.stringify({ echo: parsed, origin: process.argv[2] ?? "" }), "utf8");
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32LE(reply.byteLength, 0);
    process.stdout.write(Buffer.concat([hdr, reply]));
  }
});
`,
        );
        yield* fs.chmod(hostScript, 0o755);

        const manifestPath = path.join(hostsDir, "com.test.echo.json");
        yield* fs.writeFileString(
          manifestPath,
          JSON.stringify({
            name: "com.test.echo",
            description: "Test echo host",
            path: hostScript,
            type: "stdio",
            allowed_origins: [EXT_ORIGIN],
          }),
        );

        const service = yield* DesktopNativeMessaging.make({
          searchDirs: [hostsDir],
        }).pipe(
          Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
            platform,
            homeDirectory: tempDir,
          } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
        );

        // Unauthorized extension origin fails closed.
        const forbidden = yield* Effect.result(
          service.sendOneShot({
            bindingKey: "env:work",
            extensionId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            hostName: "com.test.echo",
            message: { ping: 1 },
          }),
        );
        expect(forbidden._tag).toBe("Failure");
        if (forbidden._tag === "Failure") {
          expect(forbidden.failure.reason).toBe("native-messaging-denied");
        }

        // Invalid host name fails closed.
        const badName = yield* Effect.result(
          service.sendOneShot({
            bindingKey: "env:work",
            extensionId: EXT_ID,
            hostName: "../com.test.echo",
            message: { ping: 1 },
          }),
        );
        expect(badName._tag).toBe("Failure");
        if (badName._tag === "Failure") {
          expect(badName.failure.reason).toBe("native-messaging-denied");
        }

        // One-shot roundtrip succeeds.
        const oneShotReply = yield* service.sendOneShot({
          bindingKey: "env:work",
          extensionId: EXT_ID,
          hostName: "com.test.echo",
          message: { action: "unlock" },
        });
        expect(oneShotReply).toEqual({
          echo: { action: "unlock" },
          origin: EXT_ORIGIN,
        });

        // Persistent port exchanges messages, reports active activity, and terminates on killForBinding.
        let resolveReply!: (value: unknown) => void;
        const replyPromise = new Promise<unknown>((resolve) => {
          resolveReply = resolve;
        });
        let resolveDisconnect!: (value: string | undefined) => void;
        const disconnectPromise = new Promise<string | undefined>((resolve) => {
          resolveDisconnect = resolve;
        });
        const { portId } = yield* service.connectPort({
          bindingKey: "env:work",
          extensionId: EXT_ID,
          hostName: "com.test.echo",
          onMessage: (payload) => {
            resolveReply(payload);
          },
          onDisconnect: (error) => {
            resolveDisconnect(error);
          },
        });
        expect(service.hasActiveActivity("env:work", EXT_ID)).toBe(true);
        yield* service.postMessage(portId, { step: "biometric" });
        expect(yield* Effect.promise(() => replyPromise)).toEqual({
          echo: { step: "biometric" },
          origin: EXT_ORIGIN,
        });

        yield* service.killForBinding("env:work");
        expect(yield* Effect.promise(() => disconnectPromise)).toBe("Extension stopped.");
        expect(service.hasActiveActivity("env:work", EXT_ID)).toBe(false);
      }).pipe(Effect.scoped),
  );
});
