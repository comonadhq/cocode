import type { AuthMcpClientAccess } from "@cocode/contracts/auth";
import type { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import type {
  OrchestrationV2LinkedSender,
  OrchestrationV2ThreadReference,
} from "@cocode/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@cocode/contracts/orchestratorMcp";
import {
  McpCapabilityUnavailableError,
  PreviewAutomationUnavailableError,
} from "@cocode/contracts/previewAutomation";
import type { ProviderInstanceId } from "@cocode/contracts/providerInstance";
import type { ProviderInteractionMode, RuntimeMode } from "@cocode/contracts/providerPolicy";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { McpToolExposureMode } from "@cocode/provider-core/server/mcpSession";
import { formatThreadLink, hostedThreadLink } from "@cocode/shared/threadLinks";
import type { QuestionnaireCancellation } from "../orchestration-v2/QuestionnaireService.ts";

const ALL_MCP_CAPABILITIES = [
  "preview",
  "orchestration",
  "worktree",
  "device",
  "pull-requests",
  "issues",
  "background-wait",
  "captain",
] as const;
export type McpCapability = (typeof ALL_MCP_CAPABILITIES)[number];

export interface McpThreadCaller {
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  /** A delegated child task; its parent owns the work it hands back. */
  readonly subagent?: boolean;
}

/** The MCP client name the `cocode` CLI connects with. */
export const CLI_CLIENT_NAME = "cocode-thread-cli";

export interface McpClientCaller {
  readonly sessionId: string;
  readonly label: string;
  readonly access: AuthMcpClientAccess;
  /**
   * Another CoCode environment's peer link. What it starts here carries its
   * session as `linkOrigin`, and it changes only that work (`linkOrigin.ts`).
   */
  readonly linked?: boolean | undefined;
  /** When a peer link's session ends unless it is used again, answered as `CoCode-Link-Expires-At`. */
  readonly linkExpiresAt?: DateTime.Utc | undefined;
  /**
   * Narrower modes the client asked for on this request (`CoCode-Mode-Limit`):
   * another environment passing on the limits of the agent it calls for.
   */
  readonly narrowedTo?: ClientModes | undefined;
  /** A linked environment's thread this request is made for (`CoCode-Sender-Thread`). */
  readonly senderThread?: OrchestrationV2LinkedSender | undefined;
  readonly hostedAppUrl?: string | undefined;
}

/**
 * `CoCode-Mode-Limit: <runtimeMode>/<interactionMode>` lets an OAuth client cap
 * a request below what it was approved with: another environment passes on
 * the limits of the agent it calls for. It can only narrow (see
 * `clientModeCeiling`), so a client gains nothing by sending a broad one.
 */
export const MODE_LIMIT_HEADER = "cocode-mode-limit";

/**
 * `CoCode-Link-Expires-At: <ISO time>` answers a peer link's request with when its
 * session now ends. Using a link renews it, so the linking side keeps this.
 */
export const LINK_EXPIRES_AT_HEADER = "cocode-link-expires-at";

/**
 * `CoCode-Keep-Link-Expiry: 1` marks a peer link's request that its server makes on its own, with
 * no user behind it. The session is verified as usual but keeps its expiry. Older peers ignore
 * it; one with the `delegationClaims` capability reads it.
 */
export const KEEP_LINK_EXPIRY_HEADER = "cocode-keep-link-expiry";

/**
 * `CoCode-Sender-Thread: <environmentId>/<threadId>/<title>`, each URI-encoded: the
 * thread another environment makes a request for, so what it sends here can name
 * it. Read only from a linked client.
 */
export const SENDER_THREAD_HEADER = "cocode-sender-thread";

/** A header because older peers reject unknown tool arguments. */
export const QUESTION_CURSOR_HEADER = "cocode-question-cursor";
/** On a linked captain's stop: the takeover it stops under. A thread under another is left alone. */
export const CAPTAIN_CLAIM_HEADER = "cocode-captain-claim";

/**
 * `CoCode-Link-Label: <URI-encoded name>`: a linked environment's current name. The
 * session keeps the name it had when it paired, so a rename reaches here this way.
 * Read only from a linked client.
 */
export const LINK_LABEL_HEADER = "cocode-link-label";

export interface ClientModes {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}

const runtimeModeRank: Record<RuntimeMode, number> = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  auto: 2,
  "full-access": 3,
};
const interactionModeRank: Record<ProviderInteractionMode, number> = { plan: 0, default: 1 };

/**
 * The modes a client caller's writes are capped at: what it was approved
 * with, narrowed by what it asked for on this request. A read-only client
 * never reaches a write (`McpToolAccess` refuses it first), so it maps to the
 * lowest runtime mode rather than to nothing.
 */
export const clientModeCeiling = (client: McpClientCaller | undefined): ClientModes => {
  const approved: ClientModes = {
    runtimeMode:
      client === undefined || client.access === "read-only" ? "approval-required" : client.access,
    interactionMode: "default",
  };
  const asked = client?.narrowedTo;
  if (asked === undefined) return approved;
  return {
    runtimeMode:
      runtimeModeRank[asked.runtimeMode] < runtimeModeRank[approved.runtimeMode]
        ? asked.runtimeMode
        : approved.runtimeMode,
    interactionMode:
      interactionModeRank[asked.interactionMode] < interactionModeRank[approved.interactionMode]
        ? asked.interactionMode
        : approved.interactionMode,
  };
};

/** A client approved above the policy ceiling acts as if it had narrowed itself to the ceiling. */
export const withRuntimeModeCeiling = (
  scope: McpInvocationScope,
  ceiling: RuntimeMode | undefined,
): McpInvocationScope => {
  if (ceiling === undefined) return scope;
  if (scope.client === undefined) return { ...scope, runtimeModeCeiling: ceiling };
  const asked = scope.client.narrowedTo;
  return {
    ...scope,
    runtimeModeCeiling: ceiling,
    client: {
      ...scope.client,
      narrowedTo: {
        runtimeMode:
          asked !== undefined && runtimeModeRank[asked.runtimeMode] < runtimeModeRank[ceiling]
            ? asked.runtimeMode
            : ceiling,
        interactionMode: asked?.interactionMode ?? "default",
      },
    },
  };
};

/** Thread callers default to their own thread; client callers need thread for tools that act as the caller. */
export interface McpInvocationScope {
  /** HTTP requests can defer work until the server finishes writing the reply. */
  readonly afterResponseSent?: (work: Effect.Effect<void>) => Effect.Effect<void>;
  readonly questionCursor?: string | undefined;
  /** See `CAPTAIN_CLAIM_HEADER`. */
  readonly captainClaimId?: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly capabilities: ReadonlySet<McpCapability>;
  readonly issuedAt: number;
  readonly requestNamespace: string;
  readonly thread: McpThreadCaller | undefined;
  readonly client: McpClientCaller | undefined;
  /** False while the Linked environments beta is off here; `/mcp` reads it per request. */
  readonly linkedEnvironments?: boolean;
  /** The broadest runtime mode an administrator lets a thread run in here. Unset is full access. */
  readonly runtimeModeCeiling?: RuntimeMode | undefined;
  /** True while Labs → Workflows is on here; `/mcp` reads it per request. Unset is off. */
  readonly workflows?: boolean;
  readonly threadGroups?: boolean;
  /**
   * The origin this `/mcp` request reached, e.g. a CoCode Connect tunnel. Hosted clients cannot
   * see the URL they were configured with, so links they must fetch carry it. Unset in-process.
   */
  readonly origin?: string | undefined;
  /** False when the calling thread's project is on no forge CoCode reads; `/mcp` reads it per request. */
  readonly forge?: boolean;
  /** Set from `cocode-tool-exposure` when an ACP client defers optional CoCode MCP tools. */
  readonly toolExposure?: McpToolExposureMode | undefined;
}

/** The thread whose agent is calling: one here, or a linked environment's calling through its link. */
export const callerThread = (
  scope: Pick<McpInvocationScope, "thread" | "client">,
): OrchestrationV2ThreadReference | undefined =>
  scope.thread === undefined ? scope.client?.senderThread : { threadId: scope.thread.threadId };

/**
 * CoCode renders `cocode-thread://` links as thread chips. Other MCP clients cannot open them, so
 * they get the hosted link Copy thread copies, which opens the thread in either app or a browser.
 * A known `title` labels the chip for clients that cannot load this environment's threads.
 */
export const threadLinkFor = (
  scope: Pick<McpInvocationScope, "environmentId" | "client">,
  threadId: ThreadId,
  title?: string,
): string => {
  const hostedAppUrl = scope.client?.hostedAppUrl;
  const ref = { environmentId: scope.environmentId, threadId };
  return hostedAppUrl === undefined
    ? formatThreadLink(ref, title)
    : hostedThreadLink(ref, hostedAppUrl);
};

export class McpInvocationContext extends Context.Service<
  McpInvocationContext,
  McpInvocationScope
>()("cocode/mcp/McpInvocationContext") {}

export class McpInvocationCancellation extends Context.Service<
  McpInvocationCancellation,
  QuestionnaireCancellation
>()("cocode/mcp/McpInvocationContext/McpInvocationCancellation") {}

export const pendingUploadOwner = (scope: McpInvocationScope): string =>
  scope.thread === undefined ? scope.requestNamespace : `thread:${scope.thread.threadId}`;

/**
 * `McpSchema.EnabledWhen` for tools a delegated child must not see or call.
 * EnabledWhen only receives the MCP client profile, so read the CoCode caller from the request fiber.
 */
export const hiddenFromSubagents = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return scope?.thread?.subagent !== true;
};

export const hiddenFromOutsideClients = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return scope === undefined || scope.thread !== undefined;
};

/** `hiddenFromOutsideClients`, and hidden from a thread whose provider cannot hold for background work. */
export const hiddenWithoutBackgroundWait = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return (
    scope === undefined || (scope.thread !== undefined && scope.capabilities.has("background-wait"))
  );
};

/** `McpSchema.EnabledWhen` for the one way a captain speaks to the user. */
export const captainsOnly = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return scope === undefined || scope.capabilities.has("captain");
};

/** `McpSchema.EnabledWhen` for tools only a client outside a thread drives, such as the CLI. */
export const hiddenFromThreads = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return scope?.thread === undefined;
};

/**
 * `McpSchema.EnabledWhen` for tools one environment calls on another over a link, which no agent
 * and no other outside client is offered. Discovery only: the handler refuses the call too.
 */
export const linkedCallersOnly = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return scope?.client?.linked === true;
};

/** `McpSchema.EnabledWhen` for tools that only serve links, hidden while the beta is off. */
export const hiddenWhileLinksOff = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return scope?.linkedEnvironments !== false;
};

export const hiddenWhileThreadGroupsOff = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return scope?.threadGroups === true;
};

/** `McpSchema.EnabledWhen` for workflow event types: outside clients only, while Workflows is on. */
export const hiddenUnlessWorkflowEvents = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return scope !== undefined && scope.thread === undefined && scope.workflows === true;
};

/** `McpSchema.EnabledWhen` for tools that act on the thread's forge, hidden where it has none. */
export const hiddenWithoutForge = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope = fiber && Context.getOrUndefined(fiber.context, McpInvocationContext);
  return scope?.forge !== false;
};

export type McpCapabilityError<C extends McpCapability> = C extends "preview"
  ? PreviewAutomationUnavailableError
  : McpCapabilityUnavailableError;

const missingCapability = (
  invocation: McpInvocationScope,
  capability: McpCapability,
): PreviewAutomationUnavailableError | McpCapabilityUnavailableError => {
  const fields = {
    environmentId: invocation.environmentId,
    ...(invocation.thread === undefined
      ? {}
      : {
          threadId: invocation.thread.threadId,
          providerSessionId: invocation.thread.providerSessionId,
          providerInstanceId: invocation.thread.providerInstanceId,
        }),
  };
  return capability === "preview"
    ? new PreviewAutomationUnavailableError({ capability, ...fields })
    : new McpCapabilityUnavailableError({ capability, ...fields });
};

export const requireMcpCapability = <const C extends McpCapability>(
  capability: C,
): Effect.Effect<McpInvocationScope, McpCapabilityError<C>, McpInvocationContext> =>
  McpInvocationContext.pipe(
    Effect.filterOrFail(
      (invocation) => invocation.capabilities.has(capability),
      (invocation) => missingCapability(invocation, capability) as McpCapabilityError<C>,
    ),
    Effect.withSpan("mcp.requireCapability"),
  );

export const requireThreadMcpCapability = <const C extends "preview" | "device">(
  capability: C,
): Effect.Effect<McpThreadInvocationScope, McpCapabilityError<C>, McpInvocationContext> =>
  McpInvocationContext.pipe(
    Effect.filterOrFail(
      (invocation): invocation is McpThreadInvocationScope =>
        invocation.capabilities.has(capability) && invocation.thread !== undefined,
      (invocation) => missingCapability(invocation, capability) as McpCapabilityError<C>,
    ),
    Effect.withSpan("mcp.requireCapability"),
  );

const threadCallerRequired = (operation: string) =>
  new OrchestratorMcpFailure({
    code: "thread_credential_required",
    message: `${operation} acts as the calling CoCode thread, so it needs an agent running inside CoCode. This MCP client signed in from outside a thread.`,
  });

export type McpThreadInvocationScope = McpInvocationScope & { readonly thread: McpThreadCaller };

export const requireThreadScope = (scope: McpInvocationScope, operation: string) =>
  scope.thread === undefined
    ? Effect.fail(threadCallerRequired(operation))
    : Effect.succeed(scope as McpThreadInvocationScope);
