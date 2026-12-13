import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { WizardPanel } from "./wizard";
it("[control:sync-fix-52638] resizes the wizard scrollbar when a taller step replaces an overflowing step", async () => {
  const step = (height: number) => (
    <div style={{ height: 200, display: "flex", flexDirection: "column" }}>
      <WizardPanel>
        <div style={{ height }}>Setup</div>
      </WizardPanel>
    </div>
  );
  await using screen = await render(step(400));
  const thumb = () =>
    screen.container
      .querySelector(
        '[data-slot="scroll-area-scrollbar"][data-orientation="vertical"] [data-slot="scroll-area-thumb"]',
      )
      ?.getBoundingClientRect().height ?? 0;
  const viewport = screen.container.querySelector('[data-slot="scroll-area-viewport"]');
  await vi.waitFor(() => expect(thumb()).toBeGreaterThan(40));
  const initial = thumb();
  const height = viewport?.clientHeight;
  await screen.rerender(step(900));
  await vi.waitFor(() => expect(viewport?.scrollHeight).toBeGreaterThan(900));
  expect(viewport?.clientHeight).toBe(height);
  await vi.waitFor(() => {
    expect(thumb()).toBeGreaterThan(0);
    expect(thumb()).toBeLessThan(initial * 0.7);
  });
});
