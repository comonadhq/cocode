import type { McpServerOAuth, ThreadToolOverrides } from "@cocode/contracts/agentTools";
import type { ProjectId } from "@cocode/contracts/baseSchemas";
import { canDisableAgentMcpServer, type ServerSettings } from "@cocode/contracts/settings";

import { mergeProjectDisabledSkills } from "./projectSettings.ts";

type EffectiveTools = Pick<ServerSettings, "disabledSkills" | "mcpServers">;

export function isSkillDisabled(disabledSkills: ReadonlyArray<string>, name: string): boolean {
  const lowered = name.toLowerCase();
  return disabledSkills.some((entry) => entry.toLowerCase() === lowered);
}

/** Whether CoCode itself gives agents a server named `name`, on the environment or in any project. */
export function isCoCodeMcpServer(
  settings: Pick<ServerSettings, "mcpServers" | "projectSettingsOverrides">,
  name: string,
): boolean {
  return (
    Object.hasOwn(settings.mcpServers, name) ||
    Object.values(settings.projectSettingsOverrides).some(
      (project) => project?.mcpServers?.[name]?.transport !== undefined,
    )
  );
}

/**
 * Whether CoCode's agent sessions skip the agent's own server `name`. A server CoCode gives agents has its
 * own switch in `mcpServers`, so the list never reaches it.
 */
export function isAgentMcpServerOff(
  settings: Pick<
    ServerSettings,
    "disabledAgentMcpServers" | "mcpServers" | "projectSettingsOverrides"
  >,
  name: string,
): boolean {
  return settings.disabledAgentMcpServers.includes(name) && !isCoCodeMcpServer(settings, name);
}

export function disabledAgentMcpServers(
  settings: Pick<
    ServerSettings,
    "disabledAgentMcpServers" | "mcpServers" | "projectSettingsOverrides"
  >,
): ReadonlyArray<string> {
  return [...new Set(settings.disabledAgentMcpServers)]
    .filter((name) => canDisableAgentMcpServer(settings, name))
    .sort();
}

/** Whether a command server starts with every session. A project's own server has its own choice. */
export function mcpServerStartsEagerly(
  settings: Pick<ServerSettings, "eagerMcpServers" | "projectSettingsOverrides">,
  projectId: ProjectId | null | undefined,
  name: string,
): boolean {
  const own =
    projectId == null
      ? undefined
      : settings.projectSettingsOverrides[projectId]?.mcpServers?.[name];
  return (own?.transport && own.eager) ?? settings.eagerMcpServers.includes(name);
}

function switchesEqual(
  left: Readonly<Record<string, boolean>> | undefined,
  right: Readonly<Record<string, boolean>> | undefined,
): boolean {
  const entries = Object.entries(left ?? {});
  const other = right ?? {};
  return (
    entries.length === Object.keys(other).length &&
    entries.every(([name, on]) => Object.hasOwn(other, name) && other[name] === on)
  );
}

/** Equal overrides whatever their key order; absent and empty read alike. */
export function threadToolOverridesEqual(
  left: ThreadToolOverrides | undefined,
  right: ThreadToolOverrides | undefined,
): boolean {
  return (
    switchesEqual(left?.mcpServers, right?.mcpServers) && switchesEqual(left?.skills, right?.skills)
  );
}

/**
 * Settings' tools with a thread's overrides applied: the thread wins. A server
 * the settings don't define is skipped; skill names match ignoring case.
 */
export function applyThreadToolOverrides<Tools extends EffectiveTools>(
  effective: Tools,
  overrides: ThreadToolOverrides | undefined,
): Tools {
  const servers = overrides?.mcpServers ?? {};
  const skills = overrides?.skills ?? {};
  if (Object.keys(servers).length === 0 && Object.keys(skills).length === 0) return effective;
  const mcpServers = Object.fromEntries(
    Object.entries(effective.mcpServers).map(([name, server]) => [
      name,
      Object.hasOwn(servers, name) ? { ...server, enabled: servers[name]! } : server,
    ]),
  ) as Tools["mcpServers"];
  const disabledSkills = mergeProjectDisabledSkills(
    effective.disabledSkills,
    Object.fromEntries(Object.entries(skills).map(([name, on]) => [name, !on])),
  );
  return { ...effective, mcpServers, disabledSkills };
}

/** Whether two HTTP MCP transports share the same OAuth client configuration. */
export function sameMcpOAuthClient(
  left: McpServerOAuth | undefined,
  right: McpServerOAuth | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  const normalizeIssuer = (value: string | undefined) => value?.replace(/\/$/, "");
  const normalizeEndpoint = (value: string | undefined) =>
    value !== undefined && URL.canParse(value) ? new URL(value).href : value;
  return (
    left.clientId === right.clientId &&
    normalizeIssuer(left.issuer) === normalizeIssuer(right.issuer) &&
    normalizeEndpoint(left.tokenEndpoint) === normalizeEndpoint(right.tokenEndpoint)
  );
}

/**
 * Whether the environment's gateway grant for `server` applies to a thread in `projectId`.
 * False when the project overrides `server` with a different URL or OAuth client (or while
 * `projectId` is unknown and some project overrides `server`'s transport).
 */
export function environmentMcpGrantApplies(
  settings: Pick<ServerSettings, "mcpServers" | "projectSettingsOverrides"> | undefined,
  projectId: ProjectId | null | undefined,
  server: string,
): boolean {
  if (settings === undefined) return true;
  if (projectId === undefined) {
    return !Object.values(settings.projectSettingsOverrides).some(
      (override) => override.mcpServers?.[server]?.transport !== undefined,
    );
  }
  const projectTransport =
    projectId === null
      ? undefined
      : settings.projectSettingsOverrides[projectId]?.mcpServers?.[server]?.transport;
  if (projectTransport === undefined) return true;
  const envTransport = settings.mcpServers[server]?.transport;
  return (
    envTransport?.type === "http" &&
    projectTransport.type === "http" &&
    envTransport.url === projectTransport.url &&
    sameMcpOAuthClient(envTransport.oauth, projectTransport.oauth)
  );
}
