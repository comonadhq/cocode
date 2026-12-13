import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@cocode/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveUnstartedThreadModelSelection } from "./unstartedThreadModel.ts";

const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
const claude = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-4-6" };
const unstarted = { modelSelection: codex, latestRun: null, itemCount: 0, runtime: null };

function codexProvider(fields: Partial<ServerProvider>): ServerProvider {
  return {
    instanceId: codex.instanceId,
    enabled: true,
    installed: false,
    status: "error",
    auth: { status: "unknown" },
    driver: ProviderDriverKind.make("codex"),
    version: null,
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...fields,
  };
}

describe("resolveUnstartedThreadModelSelection", () => {
  it("replaces an unstarted thread's seed whose agent is not installed", () => {
    expect(resolveUnstartedThreadModelSelection(unstarted, [codexProvider({})], () => claude)).toBe(
      claude,
    );
  });

  it("[control:sync-fix-52113] replaces an unstarted thread's seed whose agent is disabled", () => {
    const disabled = [codexProvider({ enabled: false, installed: true })];
    const statusDisabled = [codexProvider({ status: "disabled", installed: true })];
    expect(resolveUnstartedThreadModelSelection(unstarted, statusDisabled, () => claude)).toBe(
      claude,
    );
    expect(resolveUnstartedThreadModelSelection(unstarted, disabled, () => claude)).toBe(claude);
  });

  it("keeps the seed while its agent is still being checked, or once the thread started", () => {
    const checking = [codexProvider({ status: "warning" })];
    expect(resolveUnstartedThreadModelSelection(unstarted, checking, () => claude)).toBe(codex);
    expect(resolveUnstartedThreadModelSelection(unstarted, [], () => claude)).toBe(codex);
    expect(resolveUnstartedThreadModelSelection(unstarted, [codexProvider({})], () => null)).toBe(
      codex,
    );
    const started = { ...unstarted, itemCount: 1 };
    expect(resolveUnstartedThreadModelSelection(started, [codexProvider({})], () => claude)).toBe(
      codex,
    );
  });
});
