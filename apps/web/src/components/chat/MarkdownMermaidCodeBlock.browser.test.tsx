import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { MarkdownMermaidCodeBlock } from "./MarkdownMermaidCodeBlock";
vi.mock("./MermaidDiagram", () => ({ MermaidDiagram: () => <div>Rendered diagram</div> }));

it("[control:sync-fix-52268] offers a reversible switch only for a finished nonempty diagram", async () => {
  const block = (code: string, isStreaming = false) => (
    <MarkdownMermaidCodeBlock
      code={code}
      isStreaming={isStreaming}
      fenceTitle={null}
      theme="light"
      onExpand={() => {}}
    >
      <pre>Diagram source</pre>
    </MarkdownMermaidCodeBlock>
  );
  const graph = "graph TD\nA-->B";
  await using screen = await render(block(graph, true));
  const toggle = screen.getByRole("button", { name: "Show code" });
  await expect.element(toggle).not.toBeInTheDocument();
  await screen.rerender(block(graph));
  await expect.element(screen.getByText("Rendered diagram")).toBeVisible();
  await toggle.click();
  await expect.element(screen.getByText("Diagram source")).toBeVisible();
  await screen.getByRole("button", { name: "Show diagram" }).click();
  await expect.element(screen.getByText("Rendered diagram")).toBeVisible();
  await screen.rerender(block("  \n "));
  await expect.element(screen.getByText("Diagram source")).toBeVisible();
  await expect.element(toggle).not.toBeInTheDocument();
});
