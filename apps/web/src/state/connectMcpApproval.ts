import {
  type ConnectMcpApprovalCall,
  createConnectMcpApprovalCommand,
} from "@cocode/client-runtime/state/connectMcpApproval";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import type { EnvironmentId } from "@cocode/contracts";
import * as Result from "effect/Result";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

const connectMcpApproval = createConnectMcpApprovalCommand(connectionAtomRuntime);

export async function runConnectMcpApproval(
  environmentId: EnvironmentId,
  call: ConnectMcpApprovalCall,
) {
  const result = await connectMcpApproval.run(appAtomRegistry, { environmentId, call });
  return result._tag === "Success"
    ? Result.succeed(result.value)
    : Result.fail(squashAtomCommandFailure(result));
}
