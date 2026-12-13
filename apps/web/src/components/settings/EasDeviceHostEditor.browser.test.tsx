import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { EnvironmentId } from "@cocode/contracts";
import { EasDeviceHostEditor } from "./EasDeviceHostEditor";
import { newEasDeviceHost } from "./easDeviceHostsSettings.logic";

vi.mock("./SecretSourceInput", () => ({
  SecretSourceInput: () => null,
  useSecretSources: () => [],
}));
vi.mock("../../state/device", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const account = Atom.make(AsyncResult.initial());
  return { deviceEnvironment: { easAccount: {} }, deviceEasAccountCheck: () => account };
});
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));

it("[control:sync-fix-52919] prevents saving an Expo host after the last copy disappears", async () => {
  const props = {
    environmentId: EnvironmentId.make("local"),
    host: newEasDeviceHost("expo"),
    isNew: false,
    busy: false,
    onSave: vi.fn(),
    onClose: vi.fn(),
    removed: false,
  };
  await using screen = await render(<EasDeviceHostEditor {...props} />);
  const save = page.getByRole("button", { name: "Save host" });
  await expect.element(save).toBeEnabled();
  await screen.rerender(<EasDeviceHostEditor {...props} removed />);
  await vi.waitFor(() => expect(save.element()).toBeDisabled());
  const form = save.element().closest("form");
  if (!form) throw new Error("Host editor did not mount a form");
  form.requestSubmit();
  expect(props.onSave).not.toHaveBeenCalled();
});
