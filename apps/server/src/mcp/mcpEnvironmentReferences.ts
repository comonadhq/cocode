import type { McpServerVariable, ResolvedMcpServer } from "@cocode/contracts";
import { MCP_ENVIRONMENT_REFERENCE } from "@cocode/shared/agentTools";
import * as HostProcess from "@cocode/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { readLoginShellVariables } from "../os-jank.ts";

const serverValues = (server: ResolvedMcpServer): ReadonlyArray<string> =>
  server.transport.type === "stdio"
    ? [
        server.transport.command,
        ...server.transport.args,
        ...server.transport.env.map((v) => v.value),
      ]
    : [server.transport.url, ...server.transport.headers.map((v) => v.value)];

/** The environment variables the servers name, each once. */
function environmentReferenceNames(servers: ReadonlyArray<ResolvedMcpServer>) {
  const names = new Set<string>();
  for (const server of servers) {
    for (const value of serverValues(server)) {
      for (const match of value.matchAll(MCP_ENVIRONMENT_REFERENCE)) {
        const name = match[1];
        if (name !== undefined) names.add(name);
      }
    }
  }
  return [...names];
}

/**
 * The servers with each reference replaced by its variable's value. A server naming a variable
 * that isn't set, with no default, is left out: it would start without its credential.
 */
function expandEnvironmentReferences(
  servers: ReadonlyArray<ResolvedMcpServer>,
  lookup: (name: string) => string | undefined,
): { readonly servers: ReadonlyArray<ResolvedMcpServer>; readonly missing: ReadonlyArray<string> } {
  const missing: string[] = [];
  const expanded = servers.flatMap((server): ReadonlyArray<ResolvedMcpServer> => {
    const unset = new Set<string>();
    const expand = (value: string) =>
      value.replace(
        MCP_ENVIRONMENT_REFERENCE,
        (_match, name: string, fallback: string | undefined) => {
          const variable = lookup(name);
          // As in a shell, a default also stands in for an empty variable.
          if (fallback !== undefined)
            return variable === undefined || variable === "" ? fallback : variable;
          if (variable === undefined) unset.add(name);
          return variable ?? "";
        },
      );
    const variables = (list: ReadonlyArray<McpServerVariable>) =>
      list.map((variable) => ({ ...variable, value: expand(variable.value) }));
    const transport =
      server.transport.type === "stdio"
        ? {
            ...server.transport,
            command: expand(server.transport.command),
            args: server.transport.args.map(expand),
            env: variables(server.transport.env),
          }
        : {
            ...server.transport,
            url: expand(server.transport.url),
            headers: variables(server.transport.headers),
          };
    if (unset.size > 0) {
      missing.push(...[...unset].map((name) => `${server.name} ${name}`));
      return [];
    }
    return [{ ...server, transport }];
  });
  return { servers: expanded, missing };
}

export const resolveMcpEnvironmentReferences = Effect.fn("McpServers.resolveEnvironmentReferences")(
  function* (servers: ReadonlyArray<ResolvedMcpServer>) {
    const names = environmentReferenceNames(servers);
    if (names.length === 0) return { servers, missing: [] };
    const environment = yield* HostProcess.Environment;
    const unset = names.filter((name) => environment[name] === undefined);
    const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
    const shell =
      unset.length > 0 && Option.isSome(spawner)
        ? yield* readLoginShellVariables(unset).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner.value),
          )
        : {};
    return expandEnvironmentReferences(servers, (name) => environment[name] ?? shell[name]);
  },
);
