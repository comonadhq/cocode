import type { EnvironmentId } from "@cocode/contracts";
import { Atom, type AtomRegistry } from "effect/reactivity";

/**
 * Shared revision for an environment's Labs MCP gateway state: bumped whenever this client
 * completes a sign-in (in Settings → Tools or from a thread notice) or signs a server out, so the
 * server list and cached server icons both refresh.
 */
export const mcpGatewayRevision = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(0).pipe(
    Atom.withLabel(`environment-data:server:mcp-gateway-revision:${environmentId}`),
  ),
);

export function bumpMcpGatewayRevision(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
) {
  registry.update(mcpGatewayRevision(environmentId), (value) => value + 1);
}
