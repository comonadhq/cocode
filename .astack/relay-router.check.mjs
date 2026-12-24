import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const requests = 20;
const secretBinding = "CloudMintKeyPair_privateKey";
const root = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const relay = NodePath.join(root, "infra/relay");
const cloudflare = await NodeFSP.realpath(
  NodePath.join(relay, "node_modules/@alchemy.run/cloudflare"),
);
const importFrom = (base, specifier) =>
  import(
    NodeURL.pathToFileURL(
      NodeModule.createRequire(NodePath.join(base, "package.json")).resolve(specifier),
    ).href
  );
const Rolldown = await import(
  NodeURL.pathToFileURL(NodePath.join(cloudflare, "lib/Workers/Sources/Rolldown.js")).href
);
const Effect = await importFrom(cloudflare, "effect/Effect");
const NodeServices = await importFrom(relay, "@effect/platform-node/NodeServices");

const workersStub = `export const env = globalThis.__relayRouterCheckEnv;
export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }
export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }
export class WorkflowEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } async run() {} }
export class RpcTarget {}
export default { env, WorkerEntrypoint, DurableObject, WorkflowEntrypoint, RpcTarget };`;
const dataUrl = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
NodeModule.register(
  dataUrl(`export async function resolve(specifier, context, next) {
  return specifier.startsWith("cloudflare:")
    ? { url: ${JSON.stringify(dataUrl(workersStub))}, shortCircuit: true }
    : next(specifier, context);
}`),
);

const outDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "relay-router-check-"));
try {
  await Effect.runPromise(
    Effect.gen(function* () {
      const bundler = yield* Rolldown.WorkerBundle;
      return yield* bundler.build({
        id: "Api",
        main: NodePath.join(relay, "src/worker.ts"),
        compatibility: { date: "2026-05-22", flags: ["nodejs_compat"] },
        entry: { kind: "effect", exports: { HookInboxObject: { kind: "durableObject" } } },
        stack: { name: "CoCodeRelay", stage: "prod" },
        extraOptions: { output: { dir: outDir } },
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  const keys = NodeCrypto.generateKeyPairSync("ed25519", {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const redacted = (value) => JSON.stringify({ _tag: "Redacted", value });
  const limiter = { limit: async () => ({ success: true }) };
  const bindings = {
    RELAY_API_ZONE_NAME: "example.com",
    RELAY_TUNNEL_ZONE_NAME: "tunnel.example.com",
    RELAY_DOMAIN: "relay.example.com",
    SUPABASE_URL: "https://project.supabase.co",
    DATABASE_URL: "postgres://relay@127.0.0.1:1/relay",
    APNS_ENABLED: "false",
    [secretBinding]: redacted(keys.privateKey),
    CloudMintKeyPair_publicKey: keys.publicKey,
    ApnsDeliveryJobSigningSecret_text: redacted(NodeCrypto.randomBytes(32).toString("base64url")),
    ManagedEndpointConnectorTokenKey_text: redacted(
      NodeCrypto.randomBytes(32).toString("base64url"),
    ),
    ManagedEndpointZone_name: "tunnel.example.com",
    RelayApiZone_zoneId: "0".repeat(32),
    ALCHEMY_CLOUDFLARE_ACCOUNT_ID: "0".repeat(32),
    HookInboxObject: {
      idFromName: (name) => ({ toString: () => name }),
      get: () => ({}),
      getByName: () => ({}),
    },
    RelayHyperdrive: { connectionString: "postgres://relay@127.0.0.1:1/relay" },
    HOOK_RATE_LIMIT: limiter,
    HOOK_ENDPOINT_RATE_LIMIT: limiter,
  };
  let secretReads = 0;
  globalThis.__relayRouterCheckEnv = new Proxy(bindings, {
    get(target, key) {
      if (key === secretBinding) secretReads += 1;
      return Reflect.get(target, key);
    },
  });

  const pending = [];
  const ctx = {
    waitUntil: (promise) => pending.push(promise),
    passThroughOnException() {},
    props: {},
  };
  const { default: RelayWorker } = await import(
    NodeURL.pathToFileURL(NodePath.join(outDir, "worker.js")).href
  );
  const worker = new RelayWorker(ctx, globalThis.__relayRouterCheckEnv);
  const statuses = [];
  for (let index = 0; index < requests; index += 1) {
    const response = await worker.fetch(
      new Request("https://relay.example.com/.well-known/oauth-authorization-server"),
    );
    await response.text();
    await Promise.allSettled(pending.splice(0));
    statuses.push(response.status);
  }

  NodeAssert.deepEqual(
    statuses,
    Array.from({ length: requests }, () => 200),
  );
  NodeAssert.equal(
    secretReads,
    1,
    "[control:relay-router-once-per-isolate] buildFetch runs once per relay isolate, not once per request",
  );
  console.log(JSON.stringify({ requests, statuses: [...new Set(statuses)], secretReads }));
} finally {
  await NodeFSP.rm(outDir, { recursive: true, force: true });
}
