import { createMemoryHistory } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { getRouter } from "./router";
import { hasHostedPairingRequest, isHostedStaticApp } from "./hostedPairing";

vi.mock("./hostedPairing", { spy: true });
it("[control:sync-fix-52354] keeps the hosted result after the link clears and forgets it on exit", async () => {
  const request = vi
    .mocked(hasHostedPairingRequest)
    .mockReturnValueOnce(true)
    .mockReturnValue(false);
  vi.mocked(isHostedStaticApp).mockReturnValue(true);
  const history = createMemoryHistory({ initialEntries: ["/pair"] });
  const router = getRouter(history);
  await router.load();
  expect(router.state.location.pathname).toBe("/pair");
  await router.invalidate();
  const result = router.state.location.pathname;
  history.push("/guest");
  await router.load();
  expect(router.state.matches.at(0)?.context.authGateState.status).toBe("guest");
  history.push("/pair");
  await router.load();
  expect(request).toHaveBeenCalled();
  expect([result, router.state.location.pathname]).toEqual(["/pair", "/"]);
});
