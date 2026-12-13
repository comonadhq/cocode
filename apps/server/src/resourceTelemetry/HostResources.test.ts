import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import type * as NodeOS from "node:os";
import * as AgentScope from "@cocode/shared/AgentScope";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as Config from "../config.ts";
import * as HostResources from "./HostResources.ts";
import * as NativeTelemetryClient from "./NativeTelemetryClient.ts";

type DiskStats = { bavail: number; blocks: number; bsize: number };
const { host, setup } = vi.hoisted(() => {
  function makeHost(busy: number) {
    const disksByPath: Record<string, DiskStats> = {};
    const realPaths: Record<string, string> = {};
    const probes: {
      worktreesDisk: DiskStats | null;
      onStatfsStart: ((path: string) => void) | null;
    } = { worktreesDisk: null, onStatfsStart: null };
    return {
      busy,
      reads: 0,
      load: 0,
      disk: { bavail: 512 * 1024 * 1024, blocks: 1024 * 1024 * 1024, bsize: 512 },
      ...probes,
      disksByPath,
      hungStatfsPaths: new Set<string>(),
      deferredStatfs: new Map<string, () => void>(),
      realPaths,
      hangRealPath: false,
      realpathCalls: 0,
      hangStatfs: false,
      statfsCalls: 0,
    };
  }
  const host = makeHost(0);
  return {
    host,
    setup: (busy = 0) => {
      Object.assign(host, makeHost(busy));
    },
  };
});
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  realpath: (path: string) => {
    host.realpathCalls++;
    if (host.hangRealPath) return new Promise(() => {});
    return Promise.resolve(host.realPaths[path] ?? path);
  },
  statfs: (path: string) => {
    host.statfsCalls++;
    host.onStatfsStart?.(path);
    if (host.hangStatfs || host.hungStatfsPaths.has(path)) return new Promise(() => {});
    const resolved =
      host.disksByPath[path] ??
      (path.endsWith("/worktrees") ? host.worktreesDisk : null) ??
      host.disk;
    if (host.deferredStatfs.has(path)) {
      return new Promise<typeof resolved>((resolve) => {
        host.deferredStatfs.set(path, () => resolve(resolved));
      });
    }
    return Promise.resolve(resolved);
  },
}));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOS>();
  return {
    ...actual,
    totalmem: () => 4 * 1024 ** 3,
    loadavg: () => [host.load, host.load, host.load],
    availableParallelism: () => 8,
    cpus: () => {
      const elapsed = 100 * host.reads++;
      const times = {
        user: elapsed * host.busy,
        nice: 0,
        sys: 0,
        idle: elapsed * (1 - host.busy),
        irq: 0,
      };
      return Array.from({ length: 8 }, () => ({ model: "test", speed: 1, times }));
    },
  };
});
const layerConfig = Config.layerTest(process.cwd(), { prefix: "host-resources-" }).pipe(
  Layer.provide(NodeServices.layer),
);

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const cgroup = "/sys/fs/cgroup/cocode.slice/server.scope";
const unlimitedCgroup = {
  "/proc/self/cgroup": ["0::/cocode.slice/server.scope\n"],
  "/proc/meminfo": [`MemTotal: ${4 * 1024 * 1024} kB\nMemAvailable: ${2 * 1024 * 1024} kB\n`],
  [`${cgroup}/cpu.max`]: ["max 100000\n"],
  [`${cgroup}/cpu.stat`]: ["usage_usec 5000000\n"],
  [`${cgroup}/memory.max`]: ["max\n"],
  [`${cgroup}/memory.current`]: [`${600 * MiB}\n`],
  [`${cgroup}/memory.stat`]: [`anon ${450 * MiB}\ninactive_file ${100 * MiB}\n`],
};

const linuxHost = (files: Record<string, ReadonlyArray<string>>) => {
  const reads = new Map<string, number>();
  return HostResources.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        FileSystem.layerNoop({
          readFileString: (path) => {
            const values = files[path];
            if (!values) {
              return Effect.fail(
                PlatformError.systemError({
                  _tag: "NotFound",
                  module: "FileSystem",
                  method: "readFileString",
                  pathOrDescriptor: path,
                }),
              );
            }
            const index = reads.get(path) ?? 0;
            reads.set(path, index + 1);
            return Effect.succeed(values[Math.min(index, values.length - 1)]!);
          },
        }),
        Layer.succeed(HostProcess.Platform, "linux"),
        NativeTelemetryClient.layerTest(),
        layerConfig,
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("HostResources spawned on linux")),
        ),
      ),
    ),
  );
};

const read = Effect.gen(function* () {
  const host = yield* HostResources.HostResources;
  const fiber = yield* Effect.forkChild(host.read);
  yield* TestClock.adjust("200 millis");
  return yield* Fiber.join(fiber);
});

describe("HostResources.layer", () => {
  it.effect("reports the CPU quota and usage of the server's cgroup", () =>
    Effect.gen(function* () {
      setup();
      const snapshot = yield* read;

      assert.strictEqual(snapshot.cpuCount, 1);
      assert.strictEqual(snapshot.cpuUtilization, 0.75);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          [`${cgroup}/cpu.max`]: ["100000 100000\n"],
          [`${cgroup}/cpu.stat`]: [
            "usage_usec 5000000\nuser_usec 4000000\nsystem_usec 1000000\n",
            "usage_usec 5150000\nuser_usec 4100000\nsystem_usec 1050000\n",
          ],
        }),
      ),
    ),
  );

  it.effect("reports memory against the server cgroup's memory.max", () =>
    Effect.gen(function* () {
      setup();
      const snapshot = yield* read;

      assert.strictEqual(snapshot.totalMemoryBytes, GiB);
      assert.strictEqual(snapshot.availableMemoryBytes, GiB - 500 * MiB);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          [`${cgroup}/memory.max`]: [`${GiB}\n`],
        }),
      ),
    ),
  );

  it.effect.each([
    { slice: "/cocode-agents.slice", total: 4 * GiB, available: 2 * GiB },
    { slice: "/cocode.slice/server.scope-alt", total: 4 * GiB, available: 2 * GiB },
    { slice: "/cocode.slice/server.scope/agents.slice", total: GiB, available: GiB - 500 * MiB },
  ])(
    "[control:sync-fix-50839] reports the applicable memory limit for agents in $slice",
    ({ slice, total, available }) =>
      Effect.gen(function* () {
        setup();
        const snapshot = yield* read;

        assert.strictEqual(snapshot.totalMemoryBytes, total);
        assert.strictEqual(snapshot.availableMemoryBytes, available);
      }).pipe(
        Effect.provide(
          linuxHost({
            ...unlimitedCgroup,
            [`${cgroup}/memory.max`]: [`${GiB}\n`],
          }).pipe(
            Layer.provide(
              Layer.succeed(AgentScope.AgentScope, {
                ...AgentScope.AgentScope.defaultValue(),
                controlGroups: Effect.succeed({ slice, scopes: [] }),
              }),
            ),
          ),
        ),
      ),
  );

  it.effect("keeps host values when the cgroup has no limits", () =>
    Effect.gen(function* () {
      setup(0.25);
      const snapshot = yield* read;

      assert.strictEqual(snapshot.cpuCount, 8);
      assert.closeTo(snapshot.cpuUtilization ?? Number.NaN, 0.25, 1e-9);
      assert.strictEqual(snapshot.availableMemoryBytes, 2 * GiB);
    }).pipe(Effect.provide(linuxHost(unlimitedCgroup))),
  );

  it.effect(
    "[control:sync-disk-49104] reports deduplicated local storage disks sorted with symlinked CoCode storage first",
    () =>
      Effect.gen(function* () {
        setup();
        const config = yield* Config.ServerConfig;
        const workDisk = { bavail: 750 * 1024 * 1024, blocks: 1500 * 1024 * 1024, bsize: 1024 };
        host.disksByPath = {
          "/": { bavail: 20 * 1024 * 1024, blocks: 100 * 1024 * 1024, bsize: 1024 },
          "/work": workDisk,
          [config.baseDir]: workDisk,
          "/run/media/theo/Backup": {
            bavail: 1000 * 1024 * 1024,
            blocks: 2000 * 1024 * 1024,
            bsize: 1024,
          },
        };
        host.realPaths = {
          [config.baseDir]: "/work/.cocode",
          [config.worktreesDir]: "/work/.cocode/worktrees",
        };
        const mountInfo = [
          "34 48 0:30 / /run rw,nosuid,nodev - tmpfs tmpfs rw",
          "48 1 252:0 / / rw,relatime - ext4 /dev/mapper/vg-root rw",
          "54 48 259:2 / /boot rw,relatime - ext4 /dev/nvme0n1p2 rw",
          "67 48 252:4 / /work rw,noatime - xfs /dev/mapper/vg-work rw",
          "410 48 259:3 / /run/media/theo/Backup rw,noatime - exfat /dev/nvme1n1p1 rw",
        ].join("\n");

        const snapshot = yield* read.pipe(
          Effect.provide(linuxHost({ ...unlimitedCgroup, "/proc/self/mountinfo": [mountInfo] })),
        );

        expect(snapshot.disks).toEqual([
          { mount: "/work", freeBytes: 750 * GiB, totalBytes: 1500 * GiB, isCoCodeStorage: true },
          { mount: "/run/media/theo/Backup", freeBytes: 1000 * GiB, totalBytes: 2000 * GiB },
          { mount: "/", freeBytes: 20 * GiB, totalBytes: 100 * GiB },
        ]);
      }).pipe(Effect.provide(layerConfig)),
  );

  it.effect("drops an unmounted disk on the next Linux sample", () =>
    Effect.gen(function* () {
      setup();
      expect((yield* read).disks?.map((disk) => disk.mount)).toEqual(["/mnt/backup"]);
      yield* TestClock.adjust("6 seconds");
      const next = yield* read;
      expect(next.disks).toBeUndefined();
      expect(next.diskFreeBytes).toBe(256 * GiB);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          "/proc/self/mountinfo": ["50 48 259:1 / /mnt/backup rw,noatime - ext4 /dev/sdb rw", ""],
        }),
      ),
    ),
  );

  it.effect("bounds total in-flight native FS probes when realpath and statfs stall", () =>
    Effect.gen(function* () {
      setup();
      host.hangRealPath = true;
      host.hangStatfs = true;
      const hostResources = yield* HostResources.HostResources;
      const first = yield* Effect.forkChild(hostResources.read);
      yield* TestClock.adjust("200 millis");
      yield* TestClock.adjust("3 seconds");
      const snapshot = yield* Fiber.join(first);
      expect(snapshot.cpuCount).toBe(8);
      expect(host.statfsCalls).toBe(3);
      expect(host.realpathCalls + host.statfsCalls).toBeLessThanOrEqual(3);
      yield* TestClock.adjust("6 seconds");
      const second = yield* Effect.forkChild(hostResources.read);
      yield* TestClock.adjust("200 millis");
      yield* Fiber.join(second);
      expect(host.statfsCalls).toBe(3);
      expect(host.realpathCalls + host.statfsCalls).toBeLessThanOrEqual(3);
    }).pipe(
      Effect.ensuring(Effect.sync(setup)),
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          "/proc/self/mountinfo": ["48 1 252:0 / / rw,relatime - ext4 /dev/mapper/vg-root rw"],
        }),
      ),
    ),
  );

  it.effect("keeps CoCode pressure readable while discovery mounts are pending or stalled", () =>
    Effect.gen(function* () {
      setup();
      host.worktreesDisk = { bavail: 4 * 1024 * 1024, blocks: 2048 * 1024 * 1024, bsize: 512 };
      host.deferredStatfs.set("/", () => {});
      host.hungStatfsPaths = new Set(["/mnt/stalled-1", "/mnt/stalled-2"]);
      const rootStarted = yield* Deferred.make<void>();
      const stalledStarted = yield* Deferred.make<void>();
      host.onStatfsStart = (path) => {
        if (path === "/") Deferred.doneUnsafe(rootStarted, Exit.void);
        if (path === "/mnt/stalled-1") Deferred.doneUnsafe(stalledStarted, Exit.void);
      };
      const hostResources = yield* HostResources.HostResources;
      const sampleFiber = yield* Effect.forkChild(hostResources.read);
      yield* TestClock.adjust("200 millis");
      yield* Deferred.await(rootStarted);
      const overlappingPressure = yield* hostResources.readPressure;
      expect(overlappingPressure).toMatchObject({ disk: "severe", diskFreeBytes: 2 * GiB });
      host.deferredStatfs.get("/")?.();
      yield* Deferred.await(stalledStarted);
      yield* TestClock.adjust("2 seconds");
      const snapshot = yield* Fiber.join(sampleFiber);
      expect(snapshot.diskFreeBytes).toBe(2 * GiB);
      expect(snapshot.disks).toEqual([
        { mount: "/", freeBytes: 256 * GiB, totalBytes: 512 * GiB, isCoCodeStorage: true },
      ]);
      const pressure = yield* hostResources.readPressure;
      expect(pressure).toMatchObject({ disk: "severe", diskFreeBytes: 2 * GiB });
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          "/proc/self/mountinfo": [
            [
              "48 1 252:0 / / rw,relatime - ext4 /dev/mapper/vg-root rw",
              "50 48 259:1 / /mnt/stalled-1 rw,relatime - ext4 /dev/nvme1n1p1 rw",
              "51 48 259:2 / /mnt/stalled-2 rw,relatime - ext4 /dev/nvme2n1p1 rw",
            ].join("\n"),
          ],
        }),
      ),
    ),
  );

  it.effect("bounds total optional disk probing to one shared deadline across slow mounts", () =>
    Effect.gen(function* () {
      setup();
      const slowMounts = Array.from({ length: 8 }, (_, index) => `/mnt/slow-${index + 1}`);
      for (const mount of slowMounts) host.deferredStatfs.set(mount, () => {});
      const started1 = yield* Deferred.make<void>();
      const started2 = yield* Deferred.make<void>();
      const started3 = yield* Deferred.make<void>();
      host.onStatfsStart = (path) => {
        if (path === "/mnt/slow-1") Deferred.doneUnsafe(started1, Exit.void);
        if (path === "/mnt/slow-2") Deferred.doneUnsafe(started2, Exit.void);
        if (path === "/mnt/slow-3") Deferred.doneUnsafe(started3, Exit.void);
      };
      const hostResources = yield* HostResources.HostResources;
      const fiber = yield* Effect.forkChild(hostResources.read);
      yield* TestClock.adjust("200 millis");
      yield* Deferred.await(started1);
      yield* TestClock.adjust("700 millis");
      host.deferredStatfs.get("/mnt/slow-1")?.();
      yield* Deferred.await(started2);
      yield* TestClock.adjust("700 millis");
      host.deferredStatfs.get("/mnt/slow-2")?.();
      yield* Deferred.await(started3);
      yield* TestClock.adjust("100 millis");
      const snapshot = yield* Fiber.join(fiber);
      host.deferredStatfs.get("/mnt/slow-3")?.();
      expect(snapshot.cpuCount).toBe(8);
      expect(snapshot.disks?.map((disk) => disk.mount)).toEqual([
        "/",
        "/mnt/slow-1",
        "/mnt/slow-2",
      ]);
    }).pipe(
      Effect.provide(
        linuxHost({
          ...unlimitedCgroup,
          "/proc/self/mountinfo": [
            [
              "48 1 252:0 / / rw,relatime - ext4 /dev/mapper/vg-root rw",
              ...Array.from(
                { length: 8 },
                (_, index) =>
                  `${50 + index} 48 259:${index + 1} / /mnt/slow-${index + 1} rw,relatime - ext4 /dev/nvme${index + 1}n1p1 rw`,
              ),
            ].join("\n"),
          ],
        }),
      ),
    ),
  );

  it.effect("[control:sync-fix-53733] a slow Windows drive list reaches the next sample", () =>
    Effect.gen(function* () {
      setup();
      const started = yield* Deferred.make<void>();
      const output = yield* Deferred.make<string>();
      let launches = 0;
      const winLayer = HostResources.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            FileSystem.layerNoop({}),
            Layer.succeed(HostProcess.Platform, "win32"),
            Layer.succeed(HostProcess.Environment, { SystemRoot: "D:\\WinSys" }),
            NativeTelemetryClient.layerTest(),
            layerConfig,
            Layer.mock(ChildProcessSpawner.ChildProcessSpawner)({
              string: () =>
                Effect.gen(function* () {
                  launches++;
                  yield* Deferred.succeed(started, undefined);
                  return yield* Deferred.await(output);
                }),
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const resources = yield* HostResources.HostResources;
        const first = yield* Effect.forkChild(resources.read);
        yield* TestClock.adjust("200 millis");
        yield* Deferred.await(started);
        yield* TestClock.adjust("2 seconds");
        expect((yield* Fiber.join(first)).disks).toBeUndefined();
        yield* Deferred.succeed(output, "C:\\\tSystem\r\nD:\\\tWork\r\n");
        yield* TestClock.adjust("5 seconds");
        const next = yield* read;
        expect(next.disks?.map(({ mount, label }) => [mount, label])).toEqual([
          ["C:\\", "System"],
          ["D:\\", "Work"],
        ]);
        expect(launches).toBe(1);
      }).pipe(Effect.provide(winLayer));
    }),
  );

  it.effect("runs Windows PowerShell by absolute system path when discovering fixed drives", () =>
    Effect.gen(function* () {
      setup();
      const commands: Array<string> = [];
      const winLayer = HostResources.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            FileSystem.layerNoop({}),
            Layer.succeed(HostProcess.Platform, "win32"),
            Layer.succeed(HostProcess.Environment, { SystemRoot: "D:\\WinSys" }),
            NativeTelemetryClient.layerTest(),
            layerConfig,
            Layer.succeed(
              ChildProcessSpawner.ChildProcessSpawner,
              ChildProcessSpawner.make((command) => {
                if (command._tag === "StandardCommand") commands.push(command.command);
                return Effect.fail(
                  PlatformError.systemError({
                    _tag: "NotFound",
                    module: "ChildProcess",
                    method: "spawn",
                  }),
                );
              }),
            ),
          ),
        ),
      );
      yield* read.pipe(Effect.provide(winLayer));
      expect(commands).toEqual([
        String.raw`D:\WinSys\System32\WindowsPowerShell\v1.0\powershell.exe`,
      ]);
    }),
  );
});

describe("host mount parsers", () => {
  it("parses Linux mountinfo, filtering pseudo/boot/loop mounts and deduplicating bind, btrfs, and WSL mounts", () => {
    const mountInfo = [
      "34 48 0:30 / /run rw,nosuid - tmpfs tmpfs rw",
      "48 1 252:0 / / rw,relatime - ext4 /dev/mapper/ubuntu--vg-root rw",
      "54 48 259:2 / /boot rw,relatime - ext4 /dev/nvme0n1p2 rw",
      "60 48 7:0 / /snap/core/1 ro,nodev - squashfs /dev/loop0 ro",
      "62 48 8:16 / /mnt/readonly ro,relatime - ext4 /dev/sdb1 ro",
      "67 48 252:4 / /work rw,noatime - xfs /dev/mapper/ubuntu--vg-work rw",
      "395 48 252:4 /.cocode /home/theo/.cocode rw,noatime - xfs /dev/mapper/ubuntu--vg-work rw",
      "410 48 0:45 / /run/media/theo/My\\040Drive rw,relatime - exfat /dev/sdc1 rw",
      "420 48 0:51 /@ /mnt/btrfs rw,relatime - btrfs /dev/nvme1n1p1 rw",
      "421 48 0:52 /@home /mnt/btrfs/home rw,relatime - btrfs /dev/nvme1n1p1 rw",
      "430 48 0:60 / /tank/projects rw,noatime - zfs tank/projects rw",
      "440 48 0:70 / /mnt/c rw,noatime - 9p drvfs rw,aname=drvfs;path=C:\\;symlinkroot=/mnt/",
      "441 48 0:70 /Users /mnt/win-users rw,noatime - 9p drvfs rw,aname=drvfs;path=C:\\;symlinkroot=/mnt/",
    ].join("\n");

    expect(
      HostResources.parseLinuxMounts(mountInfo, [
        "/home/theo/.cocode",
        "/home/theo/.cocode/worktrees",
      ]),
    ).toEqual([
      { mount: "/", isCoCodeStorage: false },
      { mount: "/work", isCoCodeStorage: true },
      { mount: "/run/media/theo/My Drive", isCoCodeStorage: false },
      { mount: "/mnt/btrfs", isCoCodeStorage: false },
      { mount: "/mnt/c", isCoCodeStorage: false },
    ]);
  });

  it("parses macOS mount output, collapsing APFS containers and ignoring nobrowse/network mounts", () => {
    const mountOutput = [
      "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
      "devfs on /dev (devfs, local, nobrowse)",
      "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)",
      "/dev/disk3s7 on /Volumes/SharedPool (apfs, local, journaled)",
      "/dev/disk5s1 on /Volumes/Samsung T7 (apfs, local, nodev, nosuid, journaled)",
      "/dev/disk7s1 on /Volumes/Firefox (apfs, local, nodev, nosuid, read-only, noowners)",
      "//user@nas/share on /Volumes/NAS (smbfs, nodev, nosuid, mounted by user)",
    ].join("\n");

    expect(
      HostResources.parseDarwinMounts(mountOutput, [
        "/System/Volumes/Data/Users/theo/.cocode",
        "/Volumes/Samsung T7/worktrees",
      ]),
    ).toEqual([
      { mount: "/", isCoCodeStorage: true },
      { mount: "/Volumes/Samsung T7", label: "Samsung T7", isCoCodeStorage: true },
    ]);
  });
});

const quiet: HostResources.PressureSample = {
  memorySome: 0,
  memoryFull: 0,
  agentsMemoryFull: 0,
  memoryAvailableShare: 0.6,
  darwinMemoryLevel: null,
  cpuSome: 0,
  ioFull: 0,
  loadPerCpu: null,
  cpuIdle: null,
  diskFreeBytes: 500 * GiB,
  diskTotalBytes: 1000 * GiB,
};
const unread: HostResources.PressureSample = {
  memorySome: null,
  memoryFull: null,
  agentsMemoryFull: null,
  memoryAvailableShare: null,
  darwinMemoryLevel: null,
  cpuSome: null,
  ioFull: null,
  loadPerCpu: null,
  cpuIdle: null,
  diskFreeBytes: null,
  diskTotalBytes: null,
};
const levels = (overrides: Partial<HostResources.PressureLevels>) => ({
  ...HostResources.CALM,
  ...overrides,
});

describe("pressure levels", () => {
  it.each([
    { name: "a quiet host", previous: {}, sample: quiet, expected: {} },
    {
      name: "throttled agents, as in the 4 h freeze",
      previous: {},
      sample: { ...quiet, memorySome: 30, memoryFull: 3, agentsMemoryFull: 85 },
      expected: { memory: "severe" },
    },
    {
      name: "brief memory stalls",
      previous: {},
      sample: { ...quiet, memorySome: 12, memoryAvailableShare: 0.05 },
      expected: { memory: "elevated" },
    },
    {
      name: "severe memory pressure easing but not gone",
      previous: { memory: "severe" },
      sample: { ...quiet, memoryFull: 5, memoryAvailableShare: 0.05 },
      expected: { memory: "severe" },
    },
    {
      name: "severe memory pressure easing to stalls",
      previous: { memory: "severe" },
      sample: { ...quiet, memoryFull: 1, memoryAvailableShare: 0.05 },
      expected: { memory: "elevated" },
    },
    {
      name: "elevated memory pressure fading below its entry threshold",
      previous: { memory: "elevated" },
      sample: { ...quiet, memorySome: 5, memoryAvailableShare: 0.05 },
      expected: { memory: "elevated" },
    },
    {
      name: "elevated memory pressure gone",
      previous: { memory: "elevated" },
      sample: { ...quiet, memorySome: 1, memoryAvailableShare: 0.05 },
      expected: {},
    },
    {
      name: "macOS critical memory pressure",
      previous: {},
      sample: { ...unread, darwinMemoryLevel: 4 },
      expected: { memory: "severe" },
    },
    {
      name: "a busy CPU whose work rarely waits",
      previous: {},
      sample: { ...quiet, cpuSome: 10 },
      expected: {},
    },
    {
      name: "work waiting for a CPU most of the last minute",
      previous: {},
      sample: { ...quiet, cpuSome: 70 },
      expected: { cpu: "severe" },
    },
    {
      name: "a load average three times the CPUs, without PSI",
      previous: {},
      sample: { ...unread, loadPerCpu: 3.2, cpuIdle: 0.02 },
      expected: { cpu: "severe" },
    },
    {
      name: "a load average three times the CPUs while they sit mostly idle",
      previous: {},
      sample: { ...unread, loadPerCpu: 3.2, cpuIdle: 0.85 },
      expected: {},
    },
    {
      name: "an overload easing while the CPUs stay busy",
      previous: { cpu: "severe" },
      sample: { ...unread, loadPerCpu: 1.3, cpuIdle: 0.2 },
      expected: { cpu: "severe" },
    },
    {
      name: "an overload whose CPUs went mostly idle, as on macOS under memory pressure",
      previous: { cpu: "severe" },
      sample: { ...unread, loadPerCpu: 1.2, cpuIdle: 0.85 },
      expected: {},
    },
    {
      name: "storage stalling every task",
      previous: {},
      sample: { ...quiet, ioFull: 12 },
      expected: { io: "elevated" },
    },
    {
      name: "a disk under 20 GiB free",
      previous: {},
      sample: { ...quiet, diskFreeBytes: 15 * GiB },
      expected: { disk: "elevated" },
    },
    {
      name: "a disk under 5 GiB free",
      previous: {},
      sample: { ...quiet, diskFreeBytes: 4 * GiB },
      expected: { disk: "severe" },
    },
    {
      name: "a nearly full disk just back above its threshold",
      previous: { disk: "severe" },
      sample: { ...quiet, diskFreeBytes: 6 * GiB },
      expected: { disk: "severe" },
    },
    {
      name: "a small disk judged by its share free",
      previous: {},
      sample: { ...quiet, diskFreeBytes: 12 * GiB, diskTotalBytes: 100 * GiB },
      expected: { disk: "elevated" },
    },
    {
      name: "a sample where nothing could be read",
      previous: { memory: "severe", cpu: "elevated", io: "elevated", disk: "severe" },
      sample: unread,
      expected: { memory: "severe", cpu: "elevated", io: "elevated", disk: "severe" },
    },
  ] as const)("reads $name", ({ previous, sample, expected }) => {
    expect(HostResources.nextPressureLevels(levels(previous), sample)).toEqual(levels(expected));
  });

  it("does not say memory is slowing agents while only a job outside CoCode stalls at its own limit", () => {
    // Host-wide `full` tracks one cgroup throttled at its own limit while the agents never wait.
    const sample = { ...quiet, memorySome: 35, memoryFull: 33, agentsMemoryFull: 0 };
    expect(HostResources.nextPressureLevels(levels({}), sample).memory).not.toBe("severe");
  });
});

describe("HostResources pressure on Linux", () => {
  const scope = "/agents/owned/cocode-claude-0123abcd.scope";
  const pressured = (overrides: Record<string, ReadonlyArray<string>>) =>
    linuxHost({
      "/proc/pressure/memory": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
      "/proc/pressure/cpu": ["some avg10=90.00 avg60=75.00\nfull avg10=0.00 avg60=0.00\n"],
      "/proc/pressure/io": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
      "/sys/fs/cgroup/agents/memory.pressure": ["some avg10=0.00\nfull avg10=0.00\n"],
      [`/sys/fs/cgroup${scope}/memory.current`]: [`${900 * MiB}\n`],
      [`/sys/fs/cgroup${scope}/cpu.stat`]: ["usage_usec 0\n", "usage_usec 15000000\n"],
      ...overrides,
    }).pipe(
      Layer.provide(
        Layer.succeed(AgentScope.AgentScope, {
          ...AgentScope.AgentScope.defaultValue(),
          controlGroups: Effect.succeed({
            slice: "/agents",
            scopes: [{ path: scope, threadId: "thread-1", agent: "claude" }],
          }),
        }),
      ),
    );

  it.effect("names the agents using the most CPU while work waits for one", () =>
    Effect.gen(function* () {
      setup();
      const hostResources = yield* HostResources.HostResources;
      const samples = yield* Stream.take(hostResources.pressure, 2).pipe(
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* TestClock.adjust("5 seconds");
      const [first, second] = yield* Fiber.join(samples);
      expect(first).toMatchObject({ cpu: "severe", memory: "none", disk: "none" });
      // One reading cannot tell CPU use; the next one, 15 s of CPU in 5 s, can.
      expect(first?.heaviestAgents).toEqual([]);
      expect(second?.heaviestAgents).toEqual([
        { threadId: "thread-1", agent: "claude", memoryBytes: 960 * MiB, cpuCores: 3 },
      ]);
    }).pipe(Effect.provide(pressured({}))),
  );

  it.effect("stamps when each severe episode began, so a new one is told apart", () =>
    Effect.gen(function* () {
      setup();
      const hostResources = yield* HostResources.HostResources;
      const starts: Array<number | undefined> = [];
      for (let sample = 0; sample < 4; sample++) {
        yield* TestClock.adjust("5 seconds");
        starts.push((yield* hostResources.readPressure).severeSince?.cpu);
      }
      expect(starts).toEqual([5_000, 5_000, undefined, 20_000]);
    }).pipe(
      Effect.provide(
        pressured({
          "/proc/pressure/cpu": [
            "some avg10=90.00 avg60=75.00\nfull avg10=0.00 avg60=0.00\n",
            "some avg10=90.00 avg60=75.00\nfull avg10=0.00 avg60=0.00\n",
            "some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n",
            "some avg10=90.00 avg60=75.00\nfull avg10=0.00 avg60=0.00\n",
          ],
        }),
      ),
    ),
  );

  it.effect("starts a new episode after a gap nobody sampled", () =>
    Effect.gen(function* () {
      setup();
      const hostResources = yield* HostResources.HostResources;
      yield* TestClock.adjust("5 seconds");
      const first = (yield* hostResources.readPressure).severeSince?.cpu;
      yield* TestClock.adjust("1 minute");
      const afterGap = (yield* hostResources.readPressure).severeSince?.cpu;
      expect([first, afterGap]).toEqual([5_000, 65_000]);
    }).pipe(Effect.provide(pressured({}))),
  );

  it.effect("[control:sync-fix-52475] uses the I/O pressure of the active agent slice", () =>
    Effect.gen(function* () {
      setup();
      expect((yield* (yield* HostResources.HostResources).readPressure).io).toBe("none");
    }).pipe(
      Effect.provide(
        pressured({
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=66.00 avg60=67.00\nfull avg10=63.00 avg60=61.00\n"],
          "/sys/fs/cgroup/agents/io.pressure": ["some avg10=0.00\nfull avg10=0.00\n"],
        }),
      ),
    ),
  );

  it.effect("[control:sync-fix-51107] grades memory and I/O pressure inside a container", () =>
    Effect.gen(function* () {
      setup();
      const pressure = yield* (yield* HostResources.HostResources).readPressure;
      expect(pressure).toMatchObject({ memory: "none", io: "none" });
    }).pipe(
      Effect.provide(
        linuxHost({
          "/proc/self/cgroup": ["0::/\n"],
          "/proc/pressure/memory": ["some avg10=4.70 avg60=4.00\nfull avg10=2.80 avg60=2.40\n"],
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=66.00 avg60=67.00\nfull avg10=63.00 avg60=61.00\n"],
          "/sys/fs/cgroup/io.pressure": [
            "some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n",
          ],
          "/sys/fs/cgroup/memory.pressure": [
            "some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n",
          ],
          "/sys/fs/cgroup/memory.max": [`${192 * GiB}\n`],
          "/sys/fs/cgroup/memory.current": [`${18 * GiB}\n`],
        }),
      ),
    ),
  );

  it.effect("reports a nearly full disk with its free space", () =>
    Effect.gen(function* () {
      setup();
      host.disk = { bavail: 3 * 1024 * 1024 * 2, blocks: 1024 * 1024 * 1024, bsize: 512 };
      const pressure = yield* (yield* HostResources.HostResources).readPressure;
      expect(pressure).toMatchObject({ disk: "severe", diskFreeBytes: 3 * GiB });
    }).pipe(
      Effect.provide(
        pressured({
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
        }),
      ),
    ),
  );

  it.effect("[control:sync-fix-45690] reads container I/O pressure", () =>
    Effect.gen(function* () {
      setup();
      const pressure = yield* (yield* HostResources.HostResources).readPressure;
      expect(pressure.io).toBe("none");
    }).pipe(
      Effect.provide(
        pressured({
          "/proc/pressure/cpu": ["some avg10=0.00 avg60=0.00\nfull avg10=0.00 avg60=0.00\n"],
          "/proc/pressure/io": ["some avg10=60.00 avg60=55.00\nfull avg10=60.00 avg60=55.00\n"],
          "/sys/fs/cgroup/io.pressure": [
            "some avg10=5.00 avg60=4.50\nfull avg10=4.00 avg60=4.50\n",
          ],
        }),
      ),
    ),
  );
});

const answersOnce = (level: number) => {
  let answered = false;
  return Effect.sync(() => {
    if (answered) return null;
    answered = true;
    return level;
  });
};

const layerDarwin = (memoryPressureLevel: Effect.Effect<number | null>) =>
  HostResources.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NativeTelemetryClient.layerTest({ memoryPressureLevel }),
        Layer.succeed(HostProcess.Platform, "darwin"),
        FileSystem.layerNoop({}),
        layerConfig,
        // Under pressure a new process may never start, so sampling must not spawn one.
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("sampling spawned a process")),
        ),
      ),
    ),
  );

describe("HostResources pressure on macOS", () => {
  it.effect("reads the level from the running sidecar instead of spawning sysctl", () =>
    Effect.gen(function* () {
      setup();
      const hostResources = yield* HostResources.HostResources;
      const [first] = yield* Stream.take(hostResources.pressure, 1).pipe(Stream.runCollect);
      expect(first?.memory).toBe("severe");
      const later = yield* Stream.take(hostResources.pressure, 2).pipe(
        Stream.runCollect,
        Effect.forkScoped,
      );
      // The sidecar stops answering: the warning must not outlive the pressure.
      yield* TestClock.adjust("30 seconds");
      expect((yield* Fiber.join(later)).map((pressure) => pressure.memory)).toEqual([
        "severe",
        "none",
      ]);
    }).pipe(Effect.provide(layerDarwin(answersOnce(4)))),
  );
});
