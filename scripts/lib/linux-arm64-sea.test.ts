// TEMPORARY one-time Node fix. Remove when fixed: https://github.com/nodejs/node/issues/67048
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";
import { ChildProcessSpawner } from "effect/process";
import { assertLinuxArm64PageCompatibility, injectLinuxArm64Sea } from "./linux-arm64-sea.ts";

const unsupportedHosts = [
  { platform: "darwin", architecture: "arm64" },
  { platform: "linux", architecture: "x64" },
] satisfies ReadonlyArray<{ platform: NodeJS.Platform; architecture: NodeJS.Architecture }>;

it.effect.each(unsupportedHosts)(
  "rejects $platform/$architecture before invoking a native SEA tool",
  ({ platform, architecture }) =>
    Effect.gen(function* () {
      const error = yield* injectLinuxArm64Sea({
        bundlePath: "/unused/bootstrap.mjs",
        cliAssetPath: "/unused/binMain.mjs",
        outputPath: "/unused/cocode",
        nodeVersion: process.versions.node,
        verbose: false,
      }).pipe(
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provideService(HostProcess.Architecture, architecture),
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() =>
            Effect.fail(
              PlatformError.systemError({
                _tag: "Unknown",
                module: "ChildProcess",
                method: "spawn",
                description: "Unexpected native SEA invocation",
              }),
            ),
          ),
        ),
        Effect.flip,
      );
      expect(error.message).toBe("Linux ARM64 executables must be built on a Linux ARM64 host.");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("retains the required Node version error on a Linux ARM64 host", () =>
  Effect.gen(function* () {
    const error = yield* injectLinuxArm64Sea({
      bundlePath: "/unused/bootstrap.mjs",
      cliAssetPath: "/unused/binMain.mjs",
      outputPath: "/unused/cocode",
      nodeVersion: "0.0.0",
      verbose: false,
    }).pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Architecture, "arm64"),
      Effect.flip,
    );
    expect(error.message).toBe(
      `Linux ARM64 executables must be built with Node 0.0.0; running ${process.versions.node}.`,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

function elf(loads: Array<{ offset: bigint; address: bigint; size: bigint }>) {
  const bytes = new Uint8Array(64 + loads.length * 56);
  const view = new DataView(bytes.buffer);
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
  view.setUint16(18, 183, true);
  view.setBigUint64(32, 64n, true);
  view.setUint16(54, 56, true);
  view.setUint16(56, loads.length, true);
  loads.forEach((load, index) => {
    const start = 64 + index * 56;
    view.setUint32(start, 1, true);
    view.setBigUint64(start + 8, load.offset, true);
    view.setBigUint64(start + 16, load.address, true);
    view.setBigUint64(start + 40, load.size, true);
    view.setBigUint64(start + 48, 0x1000n, true);
  });
  return bytes;
}

describe("Linux ARM64 SEA page compatibility", () => {
  it("rejects the relocated SEA note from nightly 3512", () => {
    expect(() =>
      assertLinuxArm64PageCompatibility(
        elf([{ offset: 0x8faf000n, address: 0x1015d000n, size: 0x1003000n }]),
      ),
    ).toThrow(/64 KiB/);
  });

  it("accepts congruent offsets even with a smaller declared alignment", () => {
    expect(() =>
      assertLinuxArm64PageCompatibility(
        elf([
          { offset: 0n, address: 0x400000n, size: 0x10000n },
          { offset: 0x20000n, address: 0x420000n, size: 0x10000n },
        ]),
      ),
    ).not.toThrow();
  });

  it("rejects segments that share a 64 KiB page", () => {
    expect(() =>
      assertLinuxArm64PageCompatibility(
        elf([
          { offset: 0n, address: 0x400000n, size: 0x11000n },
          { offset: 0x11000n, address: 0x411000n, size: 0x1000n },
        ]),
      ),
    ).toThrow(/overlap/);
  });

  it("rejects missing or malformed program headers", () => {
    expect(() => assertLinuxArm64PageCompatibility(elf([]))).toThrow();
    expect(() => assertLinuxArm64PageCompatibility(new Uint8Array(64))).toThrow();
    expect(() =>
      assertLinuxArm64PageCompatibility(
        elf([{ offset: 0n, address: 0x400000n, size: 1n }]).subarray(0, 70),
      ),
    ).toThrow();
  });
});
