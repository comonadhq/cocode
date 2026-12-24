import { SharedContextPage, managedRelaySessionAtom } from "@cocode/client-runtime/relay";
import type { ScopedThreadRef } from "@cocode/contracts/environment";
import { RegistryContext } from "@effect/atom-react";
import { useGT } from "gt-react";
import { BrainIcon } from "lucide-react";
import { use } from "react";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { captureAssistantTextSelection } from "../../lib/assistantTextSelection";
import { readThreadShell } from "../../state/entities";
import type { ChatMessage } from "../../types";
import { requestSharedContextAction } from "../settings/sharedContext/sharedContextActionState";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

const canConfigureMemory = hasCloudPublicConfig();

export function AssistantMemoryButton({
  message,
  threadRef,
}: {
  readonly message: Pick<ChatMessage, "id" | "text">;
  readonly threadRef: ScopedThreadRef;
}) {
  const registry = use(RegistryContext);
  const gt = useGT();
  if (!canConfigureMemory && registry.get(managedRelaySessionAtom) === null) return null;
  const remember = (owner: Document) => {
    const session = registry.get(managedRelaySessionAtom);
    if (session === null) {
      toastManager.add({ type: "info", title: gt`Sign in to use shared context.` });
      return;
    }
    const thread = readThreadShell(threadRef);
    if (!thread) {
      toastManager.add({ type: "error", title: gt`This thread is no longer available.` });
      return;
    }
    const selected = captureAssistantTextSelection(owner.body, owner.getSelection());
    const source = selected?.source.dataset;
    const selection =
      source?.assistantCitationSource === message.id &&
      source.assistantCitationEnvironment === threadRef.environmentId &&
      source.assistantCitationThread === threadRef.threadId
        ? selected?.selector.text
        : undefined;
    requestSharedContextAction(
      {
        session,
        intent: SharedContextPage.rememberProjectMemory(thread, message.text, selection),
        rowKey: `remember:${threadRef.environmentId}:${threadRef.threadId}:${message.id}`,
      },
      registry,
    );
  };
  const label = gt`Remember for this project`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => remember(event.currentTarget.ownerDocument)}
          aria-label={label}
        />
      }
      label={label}
    >
      <BrainIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}
