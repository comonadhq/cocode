import "~/index.css";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { UsageShareBar } from "./UsageShareBar";

it("[control:sync-fix-52668] fills the cost track in proportion to the shares below one dollar", async () => {
  await using screen = await render(
    <UsageShareBar
      label="Cost"
      format={String}
      segments={[
        { label: "Input", value: 0.1, color: "blue" },
        { label: "Output", value: 0.3, color: "green" },
      ]}
    />,
  );
  const track = screen.container.querySelector('div[aria-hidden="true"]');
  if (!track || !track.firstElementChild || !track.lastElementChild)
    throw new Error("Missing cost track");
  const first = track.firstElementChild.getBoundingClientRect();
  const last = track.lastElementChild.getBoundingClientRect();
  expect(last.right).toBeCloseTo(track.getBoundingClientRect().right, 0);
  expect(last.width).toBeCloseTo(first.width * 3, 0);
});
