import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { EnvironmentId } from "@cocode/contracts";
import { UsagePriceOverrides } from "./UsagePriceOverrides";

vi.mock("../../state/presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  const entries = ["Local", "Remote"].map((label) => [
    label,
    {
      entry: { target: { label } },
      connection: { phase: "connected" },
      serverConfig: { environment: { capabilities: { usageModelAliases: true } } },
    },
  ]);
  return { environmentPresentations: { presentationsAtom: Atom.make(entries) } };
});
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  const price = { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 };
  return {
    serverEnvironment: {
      settingsValueAtom: Atom.family((id: string) =>
        Atom.make({
          usagePriceOverrides: id === "Remote" ? { demo: price } : {},
          usageModelAliases: {},
        }),
      ),
      updateSettings: {},
    },
  };
});
vi.mock("../../state/session", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const session = Atom.make(AsyncResult.initial());
  return {
    environmentSession: { sessionStateAtom: () => session },
    readEnvironmentScope: () => false,
  };
});
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));

it("[control:sync-fix-50692] lets a model-only price draft move to a destination that already has that model", async () => {
  await using _screen = await render(
    <UsagePriceOverrides
      usage={[]}
      initialModel="demo"
      initialSelectedEnvironmentIds={new Set([EnvironmentId.make("Local")])}
      onOpenChange={vi.fn()}
    />,
  );
  const apply = page.getByRole("button", { name: /Apply to/ });
  await expect.element(page.getByLabelText("New model ID")).toHaveValue("demo");
  await vi.waitFor(() => expect(apply.element()).toBeEnabled());
  await apply.click();
  await page.getByRole("menuitemcheckbox", { name: /Remote/ }).click();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(page.getByLabelText("New model ID").elements()).toHaveLength(0));
  const input = page.getByLabelText("Input price for demo");
  await userEvent.fill(input, "4");
  await expect.element(apply).toBeDisabled();
});
