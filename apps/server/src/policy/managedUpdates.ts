import { managedUpdatesMessage, type ManagedPolicyDocument } from "@cocode/contracts/managedPolicy";

/** Why the policy refuses an update a user asked for, or undefined when it allows it. */
export function managedUpdateRefusal(document: ManagedPolicyDocument | undefined) {
  return document !== undefined && document.limits?.updates?.mode === "off"
    ? managedUpdatesMessage(document.organization)
    : undefined;
}
