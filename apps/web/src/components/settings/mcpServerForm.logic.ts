import {
  McpServerName,
  type McpServerConfig,
  type McpServerOAuth,
  type McpServerTransport,
  type McpServerVariable,
} from "@cocode/contracts";
import { isMcpHttpUrl } from "@cocode/shared/agentTools";
import * as Schema from "effect/Schema";

export interface McpVariableDraft {
  readonly id: number;
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
  readonly savedAs?: string;
}

export interface McpServerDraft {
  readonly name: string;
  readonly kind: "stdio" | "http";
  readonly command: string;
  readonly args: string;
  readonly savedArgs?: ReadonlyArray<string>;
  readonly url: string;
  readonly variables: ReadonlyArray<McpVariableDraft>;
  readonly oauth: McpOAuthDraft;
}

export interface McpOAuthDraft {
  readonly manual: boolean;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly secretSaved: boolean;
  readonly issuer: string;
  readonly tokenEndpoint: string;
}

let nextVariableId = 0;
export const newVariableDraft = (): McpVariableDraft => ({
  id: nextVariableId++,
  name: "",
  value: "",
  sensitive: true,
});

export function draftOf(name: string, transport?: McpServerTransport): McpServerDraft {
  const variables = (
    transport === undefined ? [] : transport.type === "stdio" ? transport.env : transport.headers
  ).map((variable) => ({
    id: nextVariableId++,
    name: variable.name,
    value: variable.value,
    sensitive: variable.sensitive,
    ...(variable.valueRedacted === true ? { savedAs: variable.name } : {}),
  }));
  return {
    name,
    kind: transport?.type ?? "stdio",
    command: transport?.type === "stdio" ? transport.command : "",
    args: transport?.type === "stdio" ? transport.args.join("\n") : "",
    ...(transport?.type === "stdio" ? { savedArgs: transport.args } : {}),
    url: transport?.type === "http" ? transport.url : "",
    variables,
    oauth: oauthDraftOf(transport?.type === "http" ? transport.oauth : undefined),
  };
}

function oauthDraftOf(
  oauth: Extract<McpServerTransport, { type: "http" }>["oauth"] | undefined,
): McpOAuthDraft {
  return {
    manual: oauth !== undefined,
    clientId: oauth?.clientId ?? "",
    clientSecret:
      oauth?.clientSecret?.valueRedacted === true ? "" : (oauth?.clientSecret?.value ?? ""),
    secretSaved: oauth?.clientSecret?.valueRedacted === true,
    issuer: oauth?.issuer ?? "",
    tokenEndpoint: oauth?.tokenEndpoint ?? "",
  };
}

export const keepsSavedValue = (variable: McpVariableDraft) =>
  variable.savedAs !== undefined && variable.value.length === 0;

export function keepsSavedOAuthSecret(
  draft: McpServerDraft,
  previous: McpServerConfig | undefined,
): boolean {
  const transport = previous?.transport;
  return (
    draft.oauth.secretSaved &&
    transport?.type === "http" &&
    transport.url === draft.url.trim() &&
    transport.oauth?.clientId === draft.oauth.clientId.trim() &&
    (transport.oauth.issuer ?? "") === draft.oauth.issuer.trim() &&
    (transport.oauth.tokenEndpoint ?? "") === draft.oauth.tokenEndpoint.trim()
  );
}

export type McpServerDraftProblem =
  | { readonly field: "name"; readonly reason: "invalid" | "taken" }
  | { readonly field: "command" | "url"; readonly reason: "missing" | "invalid" }
  | {
      readonly field: "issuer" | "tokenEndpoint" | "clientId";
      readonly reason: "invalid" | "missing";
    }
  | {
      readonly field: "variable";
      readonly id: number;
      readonly reason: "name" | "duplicate" | "value";
    };

const isServerName = Schema.is(McpServerName);
const VARIABLE_NAME = /^[^\s=:]+$/;

export function draftProblem(
  draft: McpServerDraft,
  taken: ReadonlySet<string>,
): McpServerDraftProblem | undefined {
  const name = draft.name.trim();
  if (!isServerName(name)) return { field: "name", reason: "invalid" };
  if (taken.has(name)) return { field: "name", reason: "taken" };
  if (draft.kind === "stdio" && draft.command.trim().length === 0) {
    return { field: "command", reason: "missing" };
  }
  if (draft.kind === "http") {
    const url = draft.url.trim();
    if (url.length === 0) return { field: "url", reason: "missing" };
    if (!isMcpHttpUrl(url)) return { field: "url", reason: "invalid" };
    const { oauth } = draft;
    if (oauth.manual) {
      if (oauth.clientId.trim().length === 0) return { field: "clientId", reason: "missing" };
      for (const field of ["issuer", "tokenEndpoint"] as const) {
        const value = oauth[field].trim();
        if (value.length === 0) continue;
        if (!URL.canParse(value) || !/^https?:$/.test(new URL(value).protocol)) {
          return { field, reason: "invalid" };
        }
      }
    }
  }
  const seen = new Set<string>();
  for (const variable of draft.variables) {
    const variableName = variable.name.trim();
    if (!VARIABLE_NAME.test(variableName)) {
      return { field: "variable", id: variable.id, reason: "name" };
    }
    const key = draft.kind === "http" ? variableName.toLowerCase() : variableName;
    if (seen.has(key)) return { field: "variable", id: variable.id, reason: "duplicate" };
    seen.add(key);
    if (variable.value.length === 0 && variable.sensitive && !keepsSavedValue(variable)) {
      return { field: "variable", id: variable.id, reason: "value" };
    }
  }
  return undefined;
}

function variableOf(serverName: string, variable: McpVariableDraft): McpServerVariable {
  const name = variable.name.trim();
  const { savedAs } = variable;
  if (savedAs === undefined || variable.value.length > 0) {
    return { name, value: variable.value, sensitive: variable.sensitive };
  }
  return {
    name,
    value: "",
    sensitive: true,
    valueRedacted: true,
    ...(savedAs === name ? {} : { storedAs: { server: serverName, variable: savedAs } }),
  };
}

function oauthOf(oauth: McpOAuthDraft): Extract<McpServerTransport, { type: "http" }>["oauth"] {
  const clientId = oauth.clientId.trim();
  if (!oauth.manual || clientId.length === 0) return undefined;
  const clientSecret: McpServerOAuth["clientSecret"] =
    oauth.clientSecret.length > 0
      ? { value: oauth.clientSecret, sensitive: true }
      : oauth.secretSaved
        ? { value: "", sensitive: true, valueRedacted: true }
        : undefined;
  return {
    clientId,
    ...(oauth.issuer.trim().length === 0 ? {} : { issuer: oauth.issuer.trim() }),
    ...(oauth.tokenEndpoint.trim().length === 0
      ? {}
      : { tokenEndpoint: oauth.tokenEndpoint.trim() }),
    ...(clientSecret === undefined ? {} : { clientSecret }),
  };
}

export function configOf(draft: McpServerDraft, previous?: McpServerConfig): McpServerConfig {
  const savedUnder = draft.name.trim();
  const variables = draft.variables.map((variable) => variableOf(savedUnder, variable));
  const oauth = oauthOf({ ...draft.oauth, secretSaved: keepsSavedOAuthSecret(draft, previous) });
  const transport: McpServerTransport =
    draft.kind === "stdio"
      ? {
          type: "stdio",
          command: draft.command.trim(),
          args:
            draft.savedArgs !== undefined && draft.args === draft.savedArgs.join("\n")
              ? draft.savedArgs
              : draft.args.split("\n").filter((arg) => arg.trim().length > 0),
          env: variables,
        }
      : {
          type: "http",
          url: draft.url.trim(),
          headers: variables,
          ...(oauth === undefined ? {} : { oauth }),
        };
  return { enabled: previous?.enabled ?? true, transport };
}
