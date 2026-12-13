import { type RemoteOpenTarget } from "@cocode/contracts";
import { isLocalLoopbackHost, isTailnetHost } from "@cocode/shared/hostClassification";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as NetService from "@cocode/shared/Net";
import { readTailscaleSshEnabled, readTailscaleStatus } from "@cocode/tailscale";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { makeStaleWhileRevalidate } from "./staleWhileRevalidate.ts";

const SSH_PORT = 22;
const TARGETS_CACHE_TTL = "60 seconds";

export class RemoteOpenTargets extends Context.Service<
  RemoteOpenTargets,
  {
    readonly resolveTargets: () => Effect.Effect<ReadonlyArray<RemoteOpenTarget>>;
  }
>()("cocode/environment/RemoteOpenTargets") {}

/** @public */
export const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const net = yield* NetService.NetService;

  const sshdListensOnAny = (addresses: Iterable<string>) =>
    Effect.forEach(addresses, (address) => net.hasListenerOnHost(SSH_PORT, address), {
      concurrency: 4,
    }).pipe(Effect.map((listening) => listening.includes(true)));

  const discoverTargets = Effect.gen(function* () {
    const username = yield* HostProcess.Username;

    const tailscaleStatus = yield* readTailscaleStatus.pipe(
      Effect.orElseSucceed(() => null),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const magicDnsName =
      tailscaleStatus?.running === false ? null : (tailscaleStatus?.magicDnsName ?? null);
    const hostAddresses = [...(yield* yield* HostProcess.Addresses)];
    const tailnetAddresses = new Set([
      ...(tailscaleStatus?.tailnetIpv4Addresses ?? []),
      ...hostAddresses.filter(isTailnetHost),
    ]);

    const targets: Array<RemoteOpenTarget> = [];

    if (magicDnsName !== null) {
      const sshRoute =
        (yield* sshdListensOnAny(tailnetAddresses)) ||
        (yield* readTailscaleSshEnabled.pipe(
          Effect.orElseSucceed(() => false),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        ));
      if (sshRoute) {
        targets.push({
          kind: "tailscale",
          host: magicDnsName,
          ...(username === null ? {} : { username }),
        });
      }
    }

    const lanAddresses = hostAddresses.filter(
      (address) => !isLocalLoopbackHost(address) && !tailnetAddresses.has(address),
    );
    if (!(yield* sshdListensOnAny(lanAddresses))) return targets;

    // hostname() may be an FQDN; mDNS always uses <first-label>.local.
    const hostname = yield* HostProcess.Hostname;
    const shortHostname = hostname.split(".")[0]?.trim();
    if (shortHostname !== undefined && shortHostname.length > 0) {
      targets.push({
        kind: "mdns",
        host: `${shortHostname}.local`,
        ...(username === null ? {} : { username }),
      });
    }

    return targets;
  });

  const resolveTargets = yield* makeStaleWhileRevalidate(discoverTargets, TARGETS_CACHE_TTL);

  return RemoteOpenTargets.of({
    resolveTargets: Effect.fn("RemoteOpenTargets.resolveTargets")(function () {
      return resolveTargets;
    }),
  });
});

export const layer = Layer.effect(RemoteOpenTargets, make);
