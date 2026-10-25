import { isProviderDriverKind } from "@cocode/contracts";
import { acpRegistryClient } from "@cocode/provider-acp-registry/client";
import { makeProviderClientRegistry } from "@cocode/provider-core/client";
import { cursorClient } from "@cocode/provider-cursor/client";
import { grokClient } from "@cocode/provider-grok/client";
import { museClient } from "@cocode/provider-muse/client";
import { openCodeClient } from "@cocode/provider-opencode/client";
import { piClient } from "@cocode/provider-pi/client";

const providerClients = makeProviderClientRegistry([
  cursorClient,
  grokClient,
  museClient,
  openCodeClient,
  piClient,
  acpRegistryClient,
]);

export function getProviderClient(driver: string | null | undefined) {
  return isProviderDriverKind(driver) ? providerClients.get(driver) : undefined;
}
