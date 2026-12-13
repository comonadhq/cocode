import { EnvironmentId, ThreadId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import "~/index.css";
import { ChunkedMarkdown } from "./ChunkedMarkdown";

it("steps to a document chip in an unmounted row and back to the first match", async () => {
  const chunks = [
    { text: "The report.pdf file", lines: 1 },
    ...Array.from({ length: 30 }, (_, index) => ({
      text: ("Paragraph " + index + "\n\n").repeat(10),
      lines: 20,
    })),
    { text: "![Report](./files/report.pdf)", lines: 1 },
  ];
  await using screen = await render(
    <div data-preview-panel-mode="inline" className="flex h-80 flex-col">
      <ChunkedMarkdown
        chunks={chunks}
        definitions=""
        cwd="/repo"
        relativePath="notes.md"
        threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") }}
        workspaceMutationId={null}
      />
    </div>,
  );
  const start = screen.getByText("The report.pdf file");
  await userEvent.click(start);
  const last = () =>
    screen.container.querySelector(`[data-markdown-find-row="${chunks.length - 1}"]`);
  expect(last()).toBeNull();
  await userEvent.keyboard("{ControlOrMeta>}f{/ControlOrMeta}");
  await userEvent.keyboard("report.pdf");
  const status = screen.getByRole("search").getByRole("status");
  await vi.waitFor(() => expect(status.element().textContent).toBe("1/2"));
  expect(last()).toBeNull();
  await userEvent.keyboard("{Enter}");
  const selected = () => [...(CSS.highlights.get("cocode-file-find-active") ?? [])][0];
  await vi.waitFor(() => expect(last()?.contains(selected()?.startContainer ?? null)).toBe(true));
  expect(selected()?.toString()).toBe("report.pdf");
  expect(status.element().textContent).toBe("2/2");
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  await vi.waitFor(() =>
    expect(start.element().contains(selected()?.startContainer ?? null)).toBe(true),
  );
  expect(status.element().textContent).toBe("1/2");
});
