import * as NodeNet from "node:net";
import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import { vi } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ConnectReachability from "./ConnectReachability.ts";
import { classifyReachability, type ReachabilityFacts } from "./ConnectReachability.ts";
import * as ManagedEndpointRuntime from "./ManagedEndpointRuntime.ts";

vi.mock("node:net", { spy: true });

const checkedAt = "2026-10-19T00:00:00.000Z";
const connected = {
  pid: 1,
  readyConnections: 4,
  hostname: "env.example.test",
  origin: null,
  protocol: "quic",
};
const facts = (overrides: Partial<ReachabilityFacts>): ReachabilityFacts => ({
  managedTunnelConfigured: true,
  connector: connected,
  endpoint: null,
  edgeReachable: null,
  exitNode: null,
  ...overrides,
});

describe("classifyReachability", () => {
  it.each([
    [{ kind: "status", status: 502 }, "origin_unreachable"],
    [{ kind: "status", status: 530 }, "no_connector"],
    [{ kind: "status", status: 530, cloudflareError: "1033" }, "no_connector"],
    [{ kind: "status", status: 530, cloudflareError: "1016" }, "dns_failed"],
    [{ kind: "status", status: 530, cloudflareError: "1001" }, "unexpected_response"],
    [{ kind: "network_error" }, "timeout"],
  ] as const)("maps endpoint result %o to %s", (endpoint, cause) => {
    expect(classifyReachability(facts({ endpoint, edgeReachable: true }), checkedAt)).toMatchObject(
      { status: "unreachable", cause },
    );
  });
});

interface ServedResponse {
  readonly status: number;
  readonly body: string | ReadableStream<Uint8Array> | { readonly cloudflareError: number };
}

// What Cloudflare serves for its 530 page: HTML unless the client accepts JSON.
const cloudflareErrorPage = (request: HttpClientRequest.HttpClientRequest, code: number) =>
  request.headers.accept === "application/json"
    ? JSON.stringify({ status: 530, error_code: code, error_name: "tunnel_error" })
    : `<!doctype html><h1><span>Error</span> <span>${code}</span></h1>`;

type Served = Effect.Effect<ServedResponse, HttpClientError.HttpClientError>;

const reachabilityLayer = (
  respond: Served | ((request: HttpClientRequest.HttpClientRequest) => Served),
  restartConnector: (pid: number, stillDead: Effect.Effect<boolean>) => Effect.Effect<boolean>,
) =>
  ConnectReachability.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ManagedEndpointRuntime.CloudManagedEndpointRuntime)({
          inspectConnector: Effect.succeed(connected),
          readinessChanged: Stream.never,
          restartConnector,
        }),
        Layer.mock(ServerSecretStore.ServerSecretStore)({
          get: () => Effect.succeedSome(new Uint8Array()),
          set: () => Effect.void,
        }),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            (Effect.isEffect(respond) ? respond : respond(request)).pipe(
              Effect.map(({ status, body }) =>
                HttpClientResponse.fromWeb(
                  request,
                  new Response(
                    typeof body === "object" && "cloudflareError" in body
                      ? cloudflareErrorPage(request, body.cloudflareError)
                      : body,
                    { status },
                  ),
                ),
              ),
            ),
          ),
        ),
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die("no tailscale")),
        ),
      ),
    ),
  );

const mockEdgeConnect = () =>
  vi.spyOn(NodeNet, "connect").mockImplementation(() => {
    const socket = new NodeNet.Socket();
    queueMicrotask(() => socket.emit("connect"));
    return socket;
  });

describe("ConnectReachability latest result", () => {
  it.effect(
    "[control:sync-fix-50728] hides a result checked against a connector that has since been replaced",
    () =>
      Effect.gen(function* () {
        using _connect = mockEdgeConnect();
        const layer = reachabilityLayer(Effect.succeed({ status: 200, body: "" }), () =>
          Effect.succeed(false),
        );
        yield* Effect.gen(function* () {
          const reachability = yield* ConnectReachability.ConnectReachability;
          const checked = yield* reachability.check;
          const running = { configured: true, connectorPid: connected.pid };
          expect(yield* reachability.latest(running)).toEqual(Option.some(checked));
          expect(yield* reachability.latest({ ...running, configured: false })).toEqual(
            Option.none(),
          );
          expect(
            Option.isNone(yield* reachability.latest({ configured: true, connectorPid: null })),
          ).toBe(true);
          expect(
            Option.isNone(
              yield* reachability.latest({ configured: true, connectorPid: connected.pid + 1 }),
            ),
          ).toBe(true);
        }).pipe(Effect.provide(layer));
      }),
  );
});

describe("ConnectReachability stale connector recovery", () => {
  it.effect("restarts cloudflared when Cloudflare has no connector but it reports ready", () =>
    Effect.gen(function* () {
      using _connect = mockEdgeConnect();
      const restarts = yield* Queue.unbounded<number>();
      // Cloudflare answers 530 while cloudflared still reports four ready connections.
      let status = 530;
      let body = { cloudflareError: 1033 };
      const layer = reachabilityLayer(
        Effect.sync(() => ({ status, body })),
        (pid, stillDead) =>
          stillDead.pipe(Effect.tap((dead) => (dead ? Queue.offer(restarts, pid) : Effect.void))),
      );
      yield* Effect.gen(function* () {
        const reachability = yield* ConnectReachability.ConnectReachability;

        expect(yield* reachability.check).toMatchObject({ cause: "no_connector" });
        yield* TestClock.adjust(Duration.minutes(1));
        expect(yield* Queue.size(restarts)).toBe(0);
        yield* TestClock.adjust(Duration.minutes(1));
        expect(yield* Queue.take(restarts)).toBe(connected.pid);

        yield* reachability.check;
        yield* TestClock.adjust(Duration.minutes(2));
        expect(yield* Queue.size(restarts)).toBe(0);
        yield* TestClock.adjust(Duration.minutes(2));
        expect(yield* Queue.take(restarts)).toBe(connected.pid);

        status = 200;
        expect(yield* reachability.check).toMatchObject({ status: "reachable" });
        status = 530;
        body = { cloudflareError: 1016 };
        expect(yield* reachability.check).toMatchObject({ cause: "dns_failed" });
        yield* TestClock.adjust(Duration.minutes(2));
        expect(yield* Queue.size(restarts)).toBe(0);

        body = { cloudflareError: 1033 };
        yield* reachability.check;
        yield* TestClock.adjust(Duration.minutes(2));
        expect(yield* Queue.take(restarts)).toBe(connected.pid);
      }).pipe(Effect.provide(layer));
    }),
  );
});

describe("ConnectReachability DNS failures", () => {
  // undici wraps getaddrinfo's error in `TypeError: fetch failed`. glibc behind
  // systemd-resolved can report an NXDOMAIN as EBUSY rather than ENOTFOUND.
  const lookupFailed = (code: string) =>
    Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({
          request: HttpClientRequest.get("https://env.example.test"),
          cause: new TypeError("fetch failed", {
            cause: Object.assign(new Error(`getaddrinfo ${code} env.example.test`), {
              code,
              syscall: "getaddrinfo",
              hostname: "env.example.test",
            }),
          }),
        }),
      }),
    );

  it.effect("says whether the name exists in public DNS", () =>
    Effect.gen(function* () {
      using _connect = mockEdgeConnect();
      for (const [lookupCode, dnsStatus, reason] of [
        ["ENOTFOUND", 0, "old cached answer"],
        ["ENOTFOUND", 3, "missing from public DNS"],
        ["EAI_AGAIN", 0, "does not resolve from this machine"],
      ] as const) {
        const layer = reachabilityLayer(
          (request) =>
            request.url.startsWith("https://1.1.1.1/dns-query")
              ? Effect.succeed({ status: 200, body: JSON.stringify({ Status: dnsStatus }) })
              : lookupFailed(lookupCode),
          () => Effect.succeed(false),
        );
        const result = yield* ConnectReachability.ConnectReachability.use(
          (reachability) => reachability.check,
        ).pipe(Effect.provide(layer));
        expect(result).toMatchObject({
          cause: "dns_failed",
          reason: expect.stringContaining(reason),
        });
      }
    }),
  );
});
