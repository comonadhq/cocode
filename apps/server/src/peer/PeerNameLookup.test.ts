import { requirePresent } from "@cocode/shared/testing/requirePresent";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as PeerNameLookup from "./PeerNameLookup.ts";

const LOOPBACK = [{ address: "127.0.0.1", family: 4 }];

const heldResolver = (concurrent: number) => {
  const held = new Map<
    string,
    {
      readonly lookup: Promise<unknown>;
      readonly resolve: (addresses: typeof LOOPBACK) => void;
      readonly reject: (error: Error) => void;
    }
  >();
  const started: Array<string> = [];
  let time = 0;
  const settle = (
    host: string,
    how: (lookup: NonNullable<ReturnType<typeof held.get>>) => void,
  ) => {
    const lookup = requirePresent(held.get(host));
    held.delete(host);
    how(lookup);
    return lookup.lookup.then(
      () => {},
      () => {},
    );
  };
  const names = PeerNameLookup.make(
    {
      concurrent,
      lookup: (host) => {
        started.push(host);
        const { promise, resolve, reject } = Promise.withResolvers<typeof LOOPBACK>();
        held.set(host, { lookup: promise, resolve, reject });
        return promise;
      },
    },
    () => time,
  );
  return {
    started,
    inFlight: () => held.size,
    ask: (host: string) =>
      new Promise<string | NodeJS.ErrnoException>((resolve) => {
        names.lookup(host, {}, (error, address) =>
          resolve(error ?? (typeof address === "string" ? address : "")),
        );
      }),
    advance: (ms: number) => {
      time += ms;
    },
    answer: (host: string) => settle(host, (lookup) => lookup.resolve(LOOPBACK)),
    fail: (host: string, error: Error = notFound()) =>
      settle(host, (lookup) => lookup.reject(error)),
  };
};

const slowNames = (count: number) => Array.from({ length: count }, (_, i) => `slow-${i}.example`);
const notFound = () => Object.assign(new Error("not found"), { code: "ENOTFOUND" });

it("[control:sync-fix-51284-pool] queues names past the limit instead of refusing them", async () => {
  const resolver = heldResolver(3);
  const hosts = Array.from({ length: 9 }, (_, i) => `peer-${i}.example`);
  const asked = hosts.map(resolver.ask);
  expect(resolver.started).toEqual(hosts.slice(0, 3));
  for (const host of hosts) {
    await resolver.answer(host);
  }
  expect(await Promise.all(asked)).toEqual(hosts.map(() => "127.0.0.1"));
  expect(resolver.started).toEqual(hosts);
});

it("looks a name up once however many connections wait on it, and passes its error on", async () => {
  const resolver = heldResolver(32);
  const asked = [1, 2, 3].map(() => resolver.ask("gone.example"));
  expect(resolver.started).toEqual(["gone.example"]);
  const error = notFound();
  await resolver.fail("gone.example", error);
  expect(await Promise.all(asked)).toEqual([error, error, error]);
});

it("keeps lookups of names that never answer within the limit, and known slow names in few slots", async () => {
  const resolver = heldResolver(28);
  const slow = slowNames(90);
  for (let round = 0; round < 3; round += 1) {
    for (const host of [...slow, "healthy.example"]) void resolver.ask(host);
  }
  expect(resolver.inFlight()).toBe(28);
  expect(resolver.started).toEqual(slow.slice(0, 28));

  resolver.advance(10_001);
  await Promise.all(slow.slice(0, 28).map((host) => resolver.fail(host)));
  expect(resolver.inFlight()).toBe(0);

  for (const host of slow.slice(0, 28)) void resolver.ask(host);
  const healthy = resolver.ask("healthy.example");
  expect(resolver.started.slice(28)).toEqual([...slow.slice(0, 7), "healthy.example"]);
  await resolver.answer("healthy.example");
  expect(await healthy).toBe("127.0.0.1");
});

it("looks a name up at once while the names of every other peer, never seen before, are held", async () => {
  const resolver = heldResolver(PeerNameLookup.WORKER_CONCURRENT);
  const slow = slowNames(90);
  for (const host of slow) void resolver.ask(host);
  const healthy = resolver.ask("healthy.example");
  expect(resolver.started).toEqual([...slow, "healthy.example"]);
  await resolver.answer("healthy.example");
  expect(await healthy).toBe("127.0.0.1");
});

it("[control:sync-fix-52654] caps the Windows lookup worker pool to avoid committing 2 GiB of thread stacks", () => {
  const base = {
    executable: process.execPath,
    isExecutable: false,
    environment: {},
  };
  const win = PeerNameLookup.makeWorkerResolver({ ...base, platform: "win32" });
  const linux = PeerNameLookup.makeWorkerResolver({ ...base, platform: "linux" });
  const darwin = PeerNameLookup.makeWorkerResolver({ ...base, platform: "darwin" });
  expect(win.concurrent).toBe(16);
  expect(linux.concurrent).toBe(128);
  expect(darwin.concurrent).toBe(128);
});

it.live("restarts the resolver without losing the next lookup", () =>
  Effect.promise(async () => {
    const resolver = PeerNameLookup.makeWorkerResolver({
      executable: process.execPath,
      isExecutable: false,
      environment: {},
      platform: "win32",
    });
    try {
      const first = await resolver.lookup("localhost", { all: true });
      expect(first.map((found) => found.address)).toEqual(
        expect.arrayContaining([expect.stringMatching(/^(127\.0\.0\.1|::1)$/)]),
      );
      resolver.close();
      const again = await resolver.lookup("localhost", { all: true, family: 4 });
      expect(again.map((found) => found.family)).toContain(4);
    } finally {
      resolver.close();
    }
  }),
);

it.live("stops an idle resolver and starts a new worker on demand", () =>
  Effect.promise(async () => {
    const exited = Promise.withResolvers<number | undefined>();
    const resolver = PeerNameLookup.makeWorkerResolver({
      executable: process.execPath,
      isExecutable: false,
      environment: {},
      platform: "win32",
      idleTimeoutMs: 50,
      onWorkerExit: (pid) => {
        exited.resolve(pid);
      },
    });
    try {
      expect(resolver.pid()).toBeUndefined();
      const first = await resolver.lookup("localhost", { all: true });
      expect(first.map((found) => found.address)).toContain("127.0.0.1");
      const firstPid = resolver.pid();
      if (firstPid === undefined) throw new Error("The first worker did not start");

      expect(await exited.promise).toBe(firstPid);
      expect(resolver.pid()).toBeUndefined();

      const second = await resolver.lookup("localhost", { all: true, family: 4 });
      expect(second.map((found) => found.family)).toContain(4);
      const secondPid = resolver.pid();
      if (secondPid === undefined) throw new Error("The second worker did not start");
      expect(secondPid).not.toBe(firstPid);
    } finally {
      resolver.close();
    }
  }),
);

it.live(
  "[control:sync-fix-51284-launch] resolves subsequent names locally when the worker cannot launch",
  () =>
    Effect.promise(async () => {
      const resolver = PeerNameLookup.makeWorkerResolver({
        executable: process.execPath + ".missing",
        isExecutable: true,
        environment: {},
        platform: "linux",
      });
      try {
        await expect(resolver.lookup("localhost", { all: true })).rejects.toMatchObject({
          code: "EAI_AGAIN",
        });
        const next = await resolver.lookup("localhost", { all: true, family: 4 });
        expect(next.map(({ address }) => address)).toContain("127.0.0.1");
      } finally {
        resolver.close();
      }
    }),
);
