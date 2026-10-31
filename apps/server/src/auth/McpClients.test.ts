import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as McpClients from "./McpClients.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";

const layerMcpClients = McpClients.layer.pipe(
  Layer.provide(SessionStore.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cocode-mcp-clients-test-" })),
);

it.layer(NodeServices.layer)("McpClients.layer", (it) => {
  it.effect("signs the cocode thread session in to /mcp at full access", () =>
    Effect.gen(function* () {
      const clients = yield* McpClients.McpClients;
      const issued = yield* clients.issueCliSession({ label: "cocode thread cli" });

      const session = yield* clients.authenticate(
        HttpServerRequest.fromWeb(
          new Request("http://127.0.0.1/mcp", {
            headers: { authorization: `Bearer ${issued.token}` },
          }),
        ),
      );

      expect(session).toEqual({
        sessionId: issued.sessionId,
        label: "cocode thread cli",
        access: "full-access",
        peerLink: false,
      });
    }).pipe(Effect.provide(layerMcpClients)),
  );
});
