import type {
  AuthMcpApprovalDecisionRequest,
  AuthMcpApprovalDetails,
  AuthMcpAuthorizationRequest,
  EnvironmentId,
} from "@cocode/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as HttpClient from "effect/http/HttpClient";
import type { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import { RelayConnectionTarget } from "../connection/model.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";
import { createRuntimeCommand } from "./runtime.ts";

export class ConnectMcpApprovalUnavailableError extends Schema.TaggedError<ConnectMcpApprovalUnavailableError>()(
  "ConnectMcpApprovalUnavailableError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not reach that environment through CoCode Connect with this account.";
  }
}

type ConnectMcpApprovalAnswer =
  | { readonly kind: "details"; readonly details: AuthMcpApprovalDetails }
  | { readonly kind: "redirect"; readonly url: string }
  | { readonly kind: "refused"; readonly message: string };

export type ConnectMcpApprovalCall =
  | { readonly kind: "approval"; readonly payload: AuthMcpAuthorizationRequest }
  | { readonly kind: "decision"; readonly payload: AuthMcpApprovalDecisionRequest };

const answerFrom = (
  value: AuthMcpApprovalDetails | { readonly redirectTo: string },
): ConnectMcpApprovalAnswer =>
  "redirectTo" in value
    ? { kind: "redirect", url: value.redirectTo }
    : { kind: "details", details: value };

const refused = (error: { readonly message: string }) =>
  Effect.succeed<ConnectMcpApprovalAnswer>({ kind: "refused", message: error.message });

const callConnectMcpApproval = Effect.fn("clientRuntime.state.connectMcpApproval")(
  function* (input: {
    readonly environmentId: EnvironmentId;
    readonly call: ConnectMcpApprovalCall;
  }) {
    const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
    let authorized = yield* remote.authorizeDpopHttp({
      expectedEnvironmentId: input.environmentId,
    });
    const common = {
      prepared: {
        environmentId: input.environmentId,
        httpBaseUrl: authorized.httpBaseUrl,
        httpAuthorization: authorized.httpAuthorization,
        target: new RelayConnectionTarget({
          environmentId: input.environmentId,
          label: authorized.label,
        }),
      },
      signer: yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner),
      remoteAuthorization: Option.some(
        RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization.of({
          ...remote,
          authorizeDpopHttp: Effect.fn("clientRuntime.state.connectMcpApproval.authorize")(
            function* (request) {
              if (request.rejectedAccessToken !== undefined) {
                authorized = yield* remote.authorizeDpopHttp(request);
              }
              return authorized;
            },
          ),
        }),
      ),
      group: "mcpOAuth",
      method: "POST",
      timeoutMs: 10_000,
    } as const;
    const loadApproval = Effect.fn("clientRuntime.state.connectMcpApproval.load")(
      (payload: AuthMcpAuthorizationRequest) =>
        executeAuthenticatedEnvironmentHttpRequest({
          ...common,
          url: (urls) => urls.approval(),
          request: ({ client, headers }) =>
            client
              .approval({ headers, payload })
              .pipe(Effect.map(answerFrom), Effect.catchTags({ AuthMcpApprovalError: refused })),
          isUnauthorizedResponse: (answer) =>
            answer.kind === "details" && answer.details.csrfToken === undefined,
        }),
    );
    const { call } = input;
    const answer =
      call.kind === "approval"
        ? yield* loadApproval(call.payload)
        : yield* executeAuthenticatedEnvironmentHttpRequest({
            ...common,
            url: (urls) => urls.decision(),
            request: ({ client, headers }) =>
              client.decision({ headers, payload: call.payload }).pipe(
                Effect.map(answerFrom),
                Effect.catchTags({
                  AuthMcpApprovalError: (error) =>
                    call.payload.decision._tag === "browser-session"
                      ? loadApproval(call.payload.authorization)
                      : refused(error),
                }),
              ),
          });
    return { answer, environmentUrl: authorized.httpBaseUrl, environmentLabel: authorized.label };
  },
  Effect.mapError((cause) => new ConnectMcpApprovalUnavailableError({ cause })),
);

export function createConnectMcpApprovalCommand<R, E>(
  runtime: Atom.AtomRuntime<
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization | HttpClient.HttpClient | R,
    E
  >,
) {
  return createRuntimeCommand(runtime, {
    label: "environment-data:connect-mcp-approval",
    execute: callConnectMcpApproval,
  });
}
