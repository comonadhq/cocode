import { createMcpClientEnvironmentAtoms } from "@cocode/client-runtime/state/mcpClients";

import { connectionAtomRuntime } from "../connection/runtime";

export const mcpClientEnvironment = createMcpClientEnvironmentAtoms(connectionAtomRuntime);
