import {
  AntigravitySettings,
  ClaudeSettings,
  CodexSettings,
  ProviderDriverKind,
} from "@cocode/contracts";
import { acpRegistryClient } from "@cocode/provider-acp-registry/client";
import { makeProviderClientRegistry } from "@cocode/provider-core/client";
import { cursorClient } from "@cocode/provider-cursor/client";
import { grokClient } from "@cocode/provider-grok/client";
import { museClient } from "@cocode/provider-muse/client";
import { openCodeClient } from "@cocode/provider-opencode/client";
import { piClient } from "@cocode/provider-pi/client";

export const providerClients = makeProviderClientRegistry([
  {
    driverKind: ProviderDriverKind.make("codex"),
    label: "Codex",
    settingsSchema: CodexSettings,
  },
  {
    driverKind: ProviderDriverKind.make("claudeAgent"),
    label: "Claude",
    settingsSchema: ClaudeSettings,
  },
  cursorClient,
  grokClient,
  openCodeClient,
  {
    driverKind: ProviderDriverKind.make("antigravity"),
    label: "Antigravity",
    settingsSchema: AntigravitySettings,
  },
  museClient,
  piClient,
  acpRegistryClient,
]);
