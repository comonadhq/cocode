import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { render } from "../../../test/render";
import { useHostedPromptLinkLanding } from "./HostedPromptLinkLanding";

vi.mock("~/hostedPairing", () => ({ isHostedStaticApp: () => true }));
vi.mock("~/state/environments", () => ({
  useEnvironments: () => ({ environments: [{ environmentId: "local" }], isReady: true }),
}));
vi.mock("~/hooks/useLocalStorage", () => ({ useLocalStorage: () => [null, vi.fn()] }));

function Landing() {
  return useHostedPromptLinkLanding(true) ?? <p>Thread view</p>;
}

it("[control:sync-fix-51349] continues through a thread redirect and asks again after the prompt clears", async () => {
  await using screen = await render(<Landing />, {
    router: "/threads/local/task?prompt=Review%20me",
  });
  const router = requirePresent(screen.router);
  await userEvent.click(screen.getByRole("button", { name: "Continue here" }));
  await expect.element(screen.getByText("Thread view")).toBeVisible();
  await router.navigate({ href: "/local/task?prompt=Review+me", replace: true });
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/local/task"));
  expect(screen.container.textContent).toBe("Thread view");
  await router.navigate({ href: "/local/task" });
  await router.navigate({ href: "/threads/local/task?prompt=Another" });
  await expect.element(screen.getByText("Another")).toBeVisible();
});

it.each(['"review"', "123", "1e3"])(
  "[control:sync-fix-53458] shows the original prompt %s from the history entry",
  async (prompt) => {
    await using screen = await render(<Landing />, {
      router: `/new?prompt=${encodeURIComponent(prompt)}`,
    });
    expect(screen.container.textContent).toContain(prompt);
  },
);
