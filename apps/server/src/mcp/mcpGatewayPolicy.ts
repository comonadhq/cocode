import type { ThreadToolOverrides } from "@cocode/contracts/agentTools";
import type { ProjectId } from "@cocode/contracts/baseSchemas";
import type { ServerSettings } from "@cocode/contracts/settings";

import type { StdioServer } from "./StdioMcp.ts";
import type { McpGatewayUpstream } from "./McpGateway.ts";
import { REFERENCE } from "./mcpEnvironmentReferences.ts";
import { resolveAgentTools } from "./resolveAgentTools.ts";

interface TemplateRef {
  readonly name: string;
  readonly fallback: string | undefined;
}

/**
 * Whether `value` can result from expanding `${NAME}` and `${NAME:-default}` references in
 * `template`. A set non-empty variable expands to the same text everywhere; an unset or empty
 * variable expands to each occurrence's own fallback (or `""` when none is given).
 */
const fillsTemplate = (template: string, value: string): boolean => {
  if (!template.includes("${")) return template === value;
  const literals: Array<string> = [];
  const refs: Array<TemplateRef> = [];
  let last = 0;
  for (const match of template.matchAll(REFERENCE)) {
    literals.push(template.slice(last, match.index));
    refs.push({ name: match[1]!, fallback: match[2] });
    last = match.index + match[0].length;
  }
  if (refs.length === 0) return template === value;
  literals.push(template.slice(last));
  if (!value.startsWith(literals[0]!)) return false;

  const assigned = new Map<string, string>();
  let steps = 0;
  const MAX_STEPS = 10_000;

  const matchAt = (index: number, pos: number): boolean => {
    if (++steps > MAX_STEPS) return false;
    const ref = refs[index]!;
    const nextLiteral = literals[index + 1]!;
    const isLast = index === refs.length - 1;
    const existing = assigned.get(ref.name);
    if (existing !== undefined) {
      const expanded = existing === "" && ref.fallback !== undefined ? ref.fallback : existing;
      if (!value.startsWith(expanded, pos)) return false;
      const afterRef = pos + expanded.length;
      if (isLast) return value.slice(afterRef) === nextLiteral;
      if (!value.startsWith(nextLiteral, afterRef)) return false;
      return matchAt(index + 1, afterRef + nextLiteral.length);
    }

    if (ref.fallback !== undefined && value.startsWith(ref.fallback, pos)) {
      const afterRef = pos + ref.fallback.length;
      const literalMatches = isLast
        ? value.slice(afterRef) === nextLiteral
        : value.startsWith(nextLiteral, afterRef);
      if (literalMatches) {
        assigned.set(ref.name, "");
        const matched = isLast || matchAt(index + 1, afterRef + nextLiteral.length);
        assigned.delete(ref.name);
        if (matched) return true;
      }
    }

    if (isLast) {
      if (!value.endsWith(nextLiteral)) return false;
      const end = value.length - nextLiteral.length;
      if (end < pos) return false;
      const captured = value.slice(pos, end);
      return captured.length > 0 || ref.fallback === undefined;
    }

    const start = ref.fallback === undefined ? pos : pos + 1;
    if (nextLiteral.length === 0) {
      for (let end = start; end <= value.length; end += 1) {
        assigned.set(ref.name, value.slice(pos, end));
        const matched = matchAt(index + 1, end);
        assigned.delete(ref.name);
        if (matched) return true;
      }
      return false;
    }
    let search = start;
    while (search <= value.length) {
      const found = value.indexOf(nextLiteral, search);
      if (found === -1) break;
      assigned.set(ref.name, value.slice(pos, found));
      const matched = matchAt(index + 1, found + nextLiteral.length);
      assigned.delete(ref.name);
      if (matched) return true;
      search = found + 1;
    }
    return false;
  };

  return matchAt(0, literals[0]!.length);
};

/**
 * Whether a routed config is the configured one with its `${NAME}` references expanded, as a
 * session expands them. Key order can differ between a read and a copy; values can't.
 */
const expandsTo = (configured: unknown, routed: unknown): boolean => {
  if (typeof configured === "string") {
    return typeof routed === "string" && fillsTemplate(configured, routed);
  }
  if (Array.isArray(configured)) {
    return (
      Array.isArray(routed) &&
      configured.length === routed.length &&
      configured.every((entry, index) => expandsTo(entry, routed[index]))
    );
  }
  if (configured !== null && typeof configured === "object") {
    if (routed === null || typeof routed !== "object" || Array.isArray(routed)) return false;
    const left = configured as Record<string, unknown>;
    const right = routed as Record<string, unknown>;
    const keys = Object.keys(left).filter((key) => left[key] !== undefined);
    return (
      keys.length === Object.keys(right).filter((key) => right[key] !== undefined).length &&
      keys.every((key) => expandsTo(left[key], right[key]))
    );
  }
  return configured === routed;
};

const sameConfig = (configured: unknown, routed: unknown): boolean => {
  if (Array.isArray(configured)) {
    return (
      Array.isArray(routed) &&
      configured.length === routed.length &&
      configured.every((entry, index) => sameConfig(entry, routed[index]))
    );
  }
  if (configured !== null && typeof configured === "object") {
    if (routed === null || typeof routed !== "object" || Array.isArray(routed)) return false;
    const left = configured as Record<string, unknown>;
    const right = routed as Record<string, unknown>;
    const keys = Object.keys(left).filter((key) => left[key] !== undefined);
    return (
      keys.length === Object.keys(right).filter((key) => right[key] !== undefined).length &&
      keys.every((key) => sameConfig(left[key], right[key]))
    );
  }
  return configured === routed;
};

/**
 * Whether current settings still give a thread this server, configured exactly as it was routed with. Routes and sign-ins are recorded when a session is
 * prepared; settings and the thread's switches may have changed since.
 */
export const gatewayStillAllows = (
  settings: ServerSettings,
  thread: {
    readonly projectId: ProjectId | null;
    readonly toolOverrides?: ThreadToolOverrides | undefined;
  } | null,
  upstream: McpGatewayUpstream | StdioServer,
): boolean => {
  if (thread === null) return false;
  const tools = resolveAgentTools(settings, thread.projectId, thread.toolOverrides);
  const server = tools.servers.find((candidate) => candidate.name === upstream.name);
  if (!server) return false;
  // The whole effective configuration, secrets included: a rotated or removed header or client
  // secret ends the route just as a new address does, so a route never outlives its credentials.
  // Compare the unexpanded template when recorded so fallback edits like `${TOKEN:-old}` -> `${TOKEN:-new}`
  // invalidate stale routes immediately.
  if ("configuredTransport" in upstream && upstream.configuredTransport !== undefined) {
    return sameConfig(server.transport, upstream.configuredTransport);
  }
  return expandsTo(server.transport, upstream.transport);
};

/**
 * The server the gateway would route this thread to under current settings, for one its session
 * doesn't route yet, such as one an agent just added. Undefined when the gateway wouldn't. Its
 * address may still hold `${NAME}` references; callers check it once they are expanded.
 */
export const gatewayCandidate = (
  settings: ServerSettings,
  thread: Parameters<typeof gatewayStillAllows>[1],
  name: string,
): McpGatewayUpstream | undefined => {
  if (thread === null) return undefined;
  const server = resolveAgentTools(settings, thread.projectId, thread.toolOverrides).servers.find(
    (candidate) => candidate.name === name,
  );
  return server?.transport.type === "http"
    ? { name: server.name, transport: server.transport, configuredTransport: server.transport }
    : undefined;
};
