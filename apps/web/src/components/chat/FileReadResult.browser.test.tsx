import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { FileReadResult } from "./FileReadResult";

vi.mock("./useFileReadHighlighting", () => ({
  FILE_READ_HIGHLIGHT_CHUNK_SIZE: 20,
  useFileReadHighlighting: () => ({}),
}));

it("[control:sync-fix-50424] distinguishes one line from a range in the file header and its accessible text", async () => {
  const excerpt = { path: "/workspace/spec.txt", startLine: 10, lines: ["one", "two"] };
  await using screen = await render(
    <FileReadResult excerpt={excerpt} workspaceRoot="/workspace" />,
  );
  await expect.element(screen.getByText("L10-11")).toBeVisible();
  await expect.element(screen.getByText("Lines 10–11")).toBeInTheDocument();
  await screen.rerender(
    <FileReadResult excerpt={{ ...excerpt, lines: ["one"] }} workspaceRoot="/workspace" />,
  );
  await expect.element(screen.getByText("L10", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Line 10", { exact: true })).toBeInTheDocument();
  await screen.rerender(
    <FileReadResult excerpt={{ ...excerpt, startLine: null }} workspaceRoot="/workspace" />,
  );
  await expect.element(screen.getByText(/^L(ine)?\s*\d/)).not.toBeInTheDocument();
});
