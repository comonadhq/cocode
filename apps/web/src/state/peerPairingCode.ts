import {
  createMcpApprovalCodeCommand,
  createPeerPairingCodeCommand,
  PEER_LINK_PAIRING_CODE_LABEL,
} from "@cocode/client-runtime/state/peerPairingCode";
import { runAtomCommand, squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import type {
  AuthMcpClientAccess,
  AuthPairingCredentialResult,
  EnvironmentId,
} from "@cocode/contracts";
import * as Result from "effect/Result";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

const mintPairingCode = createPeerPairingCodeCommand(connectionAtomRuntime);
const mintMcpApprovalCode = createMcpApprovalCodeCommand(connectionAtomRuntime);

/**
 * A fresh pairing code minted on `environmentId` with this client's session
 * there, for an agent sign-in with `access`. Fails with `PeerPairingCodeError`
 * when the session may not create one.
 */
export async function mintPairingCodeOn(
  environmentId: EnvironmentId,
  access: AuthMcpClientAccess,
  options: { readonly label: string; readonly purpose: "peer-link" | "agent" } = {
    label: PEER_LINK_PAIRING_CODE_LABEL,
    purpose: "peer-link",
  },
): Promise<Result.Result<string, unknown>> {
  const result = await runAtomCommand(
    appAtomRegistry,
    mintPairingCode,
    { environmentId, input: { access, ...options } },
    { reportFailure: false },
  );
  return result._tag === "Success"
    ? Result.succeed(result.value)
    : Result.fail(squashAtomCommandFailure(result));
}

/** A fresh code on `environmentId` that approves one app's sign-in at `access`. */
export async function mintMcpApprovalCodeOn(
  environmentId: EnvironmentId,
  access: AuthMcpClientAccess,
): Promise<Result.Result<AuthPairingCredentialResult, unknown>> {
  const result = await runAtomCommand(
    appAtomRegistry,
    mintMcpApprovalCode,
    { environmentId, input: access },
    { reportFailure: false },
  );
  return result._tag === "Success"
    ? Result.succeed(result.value)
    : Result.fail(squashAtomCommandFailure(result));
}
