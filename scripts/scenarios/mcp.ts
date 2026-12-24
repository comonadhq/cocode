import type { AuthMcpClientAccess } from "@cocode/contracts/auth";
import { EnvironmentHttpApi } from "@cocode/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { COCODE_HOME } from "../e2e.config.ts";
import { makeState } from "./cocode.ts";
import { ScenarioError } from "./shell.ts";

interface McpTool {
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

const callWithToken = Effect.fn("scenario.callMcpToolWithToken")(function* (
  baseUrl: string,
  token: string,
  tool: McpTool,
) {
  const client = yield* HttpClient.HttpClient;
  let sessionId: string | null = null;
  const send = Effect.fnUntraced(function* (message: object) {
    const response = yield* client.execute(
      HttpClientRequest.post(`${baseUrl}/mcp`).pipe(
        HttpClientRequest.setHeaders({
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
          ...(sessionId === null ? {} : { "mcp-session-id": sessionId }),
        }),
        HttpClientRequest.bodyJsonUnsafe({ jsonrpc: "2.0", ...message }),
      ),
    );
    sessionId = response.headers["mcp-session-id"] ?? sessionId;
    const body = yield* response.text;
    if (response.status >= 300) {
      return yield* new ScenarioError({ message: `MCP ${response.status}: ${body}` });
    }
    return body;
  });
  yield* send({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "scenario", version: "1" },
    },
  });
  yield* send({ method: "notifications/initialized" });
  return yield* send({ id: 2, method: "tools/call", params: tool });
});

/** Calls one tool on the server's MCP endpoint as an outside agent with its own access token. */
export const callMcpTool = Effect.fn("scenario.callMcpTool")(function* (
  baseUrl: string,
  access: AuthMcpClientAccess,
  tool: McpTool,
) {
  const { stdout } = yield* makeState(COCODE_HOME).cli([
    "auth",
    "session",
    "issue",
    "--token-only",
  ]);
  const headers = { authorization: `Bearer ${stdout.trim()}` };
  const api = yield* HttpApiClient.make(EnvironmentHttpApi, { baseUrl });
  return yield* Effect.acquireUseRelease(
    api.auth.createMcpPat({ headers, payload: { label: "Scenario", access, ttlDays: 1 } }),
    ({ token }) => callWithToken(baseUrl, Redacted.value(token), tool),
    ({ client }) =>
      api.auth
        .revokeClient({ headers, payload: { sessionId: client.sessionId } })
        .pipe(Effect.orDie),
  );
}, Effect.provide(FetchHttpClient.layer));
