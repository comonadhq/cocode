import { RegistryProvider } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
import { compileResolvedKeybindingsConfig } from "@cocode/shared/keybindings";
import { serverEnvironment } from "../../state/server";

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: ((environments: ReadonlyArray<{ environmentId: string }>) =>
    new Set(environments.map(({ environmentId }) => environmentId))) as never,
  readEnvironmentScope: () => true,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => {
    const environment = {
      environmentId: "env",
      label: "Build workstation",
      serverConfig: {
        keybindings: compileResolvedKeybindingsConfig([
          { command: "composer.sendBackground", key: "mod+alt+enter", when: "false" },
        ]),
        keybindingsConfigPath: null,
        availableEditors: [],
      },
    };
    return {
      scope: { kind: "environment" },
      environment,
      environments: [environment],
      connectedEnvironments: [environment],
      targets: [],
      target: null,
    };
  }) as never,
}));

import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { KeybindingsSettingsPanel } from "./KeybindingsSettings";

async function activate(locator: Locator) {
  await expect.element(locator).toBeVisible();
  await userEvent.click(locator);
}

const existingField = page.getByRole("textbox", { name: "Keybinding for Sidebar: Toggle" });
const existingPill = page.getByRole("button", { name: /^Edit shortcut for Sidebar: Toggle:/ });
const newField = page.getByRole("textbox", { name: "Keybinding for new keybinding" });

describe("Esc in a shortcut recorder", () => {
  it.each<{
    name: string;
    field: Locator;
    open: () => Promise<void>;
    expectReset: () => Promise<void>;
  }>([
    {
      name: "existing binding",
      field: existingField,
      open: () => activate(existingPill),
      expectReset: async () => {
        await expect.element(existingField).not.toBeInTheDocument();
        await expect.element(existingPill).toHaveFocus();
        await expect.element(page.getByRole("button", { name: "Save" })).not.toBeInTheDocument();
      },
    },
    {
      name: "new binding",
      field: newField,
      open: async () => {
        await activate(page.getByRole("button", { name: "Add keybinding" }));
        await expect
          .element(page.getByRole("combobox", { name: "Search", exact: true }))
          .toHaveFocus();
        await userEvent.keyboard("{Escape}");
        await activate(newField);
      },
      expectReset: async () => {
        await expect.element(newField).toHaveValue("");
        await expect.element(newField).toHaveAttribute("placeholder", "Unassigned");
      },
    },
  ])("leaves the $name field without closing Settings", async ({ field, open, expectReset }) => {
    const onOpenChange = vi.fn();
    await using _screen = await render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogPopup>
          <DialogTitle>Settings</DialogTitle>
          <KeybindingsSettingsPanel />
        </DialogPopup>
      </Dialog>,
    );

    await open();
    await userEvent.keyboard("{Control>}k{/Control}");
    await expect.element(field).not.toHaveValue("");
    await userEvent.tab();
    await activate(field);
    await expect.element(field).toHaveAttribute("placeholder", "Press shortcut");

    await userEvent.keyboard("{Escape}");

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(document.activeElement?.matches("[data-keybinding-capture]")).toBe(false);
    await expectReset();

    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
  });

  it.each([
    { name: "existing binding", field: existingField, open: () => activate(existingPill) },
    {
      name: "new binding",
      field: newField,
      open: async () => {
        await activate(page.getByRole("button", { name: "Add keybinding" }));
        await expect
          .element(page.getByRole("combobox", { name: "Search", exact: true }))
          .toHaveFocus();
        await userEvent.keyboard("{Escape}");
        await activate(newField);
      },
    },
  ])("records Shift+Esc in the $name field", async ({ field, open }) => {
    const onOpenChange = vi.fn();
    await using _screen = await render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogPopup>
          <DialogTitle>Settings</DialogTitle>
          <KeybindingsSettingsPanel />
        </DialogPopup>
      </Dialog>,
    );

    await open();
    await userEvent.keyboard("{Shift>}{Escape}{/Shift}");

    await expect.element(field).toHaveValue("shift+esc");
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

it("unassigns a default shortcut and restores its condition when one is assigned again", async () => {
  await using screen = await render(<KeybindingsSettingsPanel />);
  using upsert = vi
    .spyOn(serverEnvironment.upsertKeybinding, "run")
    .mockImplementation(() => Effect.succeed({ keybindings: [], issues: [] }));

  await screen.getByRole("button", { name: "Actions for Sidebar: Toggle" }).click();
  await screen.getByRole("menuitem", { name: "Unassign" }).click();
  expect(upsert).toHaveBeenLastCalledWith(expect.anything(), {
    environmentId: "env",
    input: {
      command: "sidebar.toggle",
      key: "mod+b",
      when: "false",
      replace: { command: "sidebar.toggle", key: "mod+b" },
    },
  });

  const unassigned = screen.getByRole("button", {
    name: "Edit shortcut for Composer: Start in Background: Unassigned",
  });
  const save = screen.getByRole("button", { name: "Save" });
  await unassigned.click();
  await userEvent.keyboard("{Control>}{Alt>}j{/Alt}{/Control}");
  await expect.element(save).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(save).not.toBeInTheDocument();

  await unassigned.click();
  await userEvent.keyboard("{Control>}{Alt>}j{/Alt}{/Control}");
  await save.click();
  expect(upsert).toHaveBeenLastCalledWith(expect.anything(), {
    environmentId: "env",
    input: expect.objectContaining({
      command: "composer.sendBackground",
      when: "composerFocus && draftThreadRoute",
      replace: { command: "composer.sendBackground", key: "mod+alt+enter", when: "false" },
    }),
  });
});

it("re-enables Save when a When editor closes on an expression it could not parse", async () => {
  await using screen = await render(
    <RegistryProvider>
      <KeybindingsSettingsPanel />
    </RegistryProvider>,
  );
  const whenTrigger = screen.getByRole("button", { name: "Edit when clause for Terminal: Toggle" });
  const expression = screen.getByRole("textbox", { name: "When expression" });

  await whenTrigger.click();
  await userEvent.type(expression, "terminalFocus");
  await userEvent.type(expression, " &&");
  await expect.element(screen.getByRole("button", { name: "Save" })).toBeDisabled();

  await userEvent.keyboard("{Escape}");
  await whenTrigger.click();

  await expect.element(expression).toHaveValue("terminalFocus");
  await expect.element(screen.getByRole("button", { name: "Save" })).toBeEnabled();
});
