import { DEFAULT_SERVER_SETTINGS } from "@cocode/contracts";
import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { hostEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { SettingsScopeProvider, useSettingsScope } from "./SettingsScopeContext";

vi.mock("../../connection/catalog", async () => {
  const { Atom } = await import("effect/reactivity");
  const entries = new Map(
    ["remote", "service"].map((id) => [id, { target: { _tag: "RelayConnectionTarget" } }]),
  );
  return { environmentCatalog: { catalogValueAtom: Atom.make({ entries }) } };
});
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => null,
  useEnvironments: () => ({
    environments: ["remote", "service"].map((environmentId) => ({
      environmentId,
      label: environmentId,
      connection: { phase: "connected" },
      serverConfig: { settings: DEFAULT_SERVER_SETTINGS },
    })),
  }),
}));
vi.mock("./useSettingsProjectGroups", () => ({ useSettingsProjectGroups: () => [] }));
vi.mock("../files/projectFilesQueryState", () => ({
  getProjectFileQueryAtom: vi.fn(),
  optimisticFileAtom: vi.fn(),
}));

function Selected() {
  const { search, environment } = useSettingsScope();
  return (
    <span>
      {search.machine ?? "all"} / {environment?.environmentId}
    </span>
  );
}

it("[control:sync-fix-53578] defaults to this computer's service with Local off and keeps explicit choices", async () => {
  const registry = AtomRegistry.make();
  using _dispose = { [Symbol.dispose]: () => registry.dispose() };
  const view = (singleEnvironment: boolean, machine?: string) => (
    <RegistryContext value={registry}>
      <SettingsScopeProvider
        singleEnvironment={singleEnvironment}
        search={{ machine }}
        onChange={() => {}}
      >
        <Selected />
      </SettingsScopeProvider>
    </RegistryContext>
  );
  await using screen = await render(view(true));
  expect(screen.container.textContent).toBe("remote / remote");
  registry.set(hostEnvironmentIdAtom, "service");
  await expect.element(screen.getByText("service / service")).toBeVisible();
  await screen.rerender(view(false));
  expect(screen.container.textContent).toBe("all / service");
  await screen.rerender(view(true, "remote"));
  expect(screen.container.textContent).toBe("remote / remote");
});
