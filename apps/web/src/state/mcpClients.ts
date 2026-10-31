import { createMcpClientsMirrorAtom } from "@cocode/client-runtime/relay";
import { createMcpClientEnvironmentAtoms } from "@cocode/client-runtime/state/mcpClients";

import { connectionAtomRuntime } from "../connection/runtime";

export const mcpClientEnvironment = createMcpClientEnvironmentAtoms(connectionAtomRuntime);
export const mcpClientsMirror = createMcpClientsMirrorAtom(connectionAtomRuntime);
