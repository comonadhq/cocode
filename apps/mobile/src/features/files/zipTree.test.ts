import { expect, it } from "vite-plus/test";
import { buildZipTree, flattenZipTree } from "./zipTree";

it("[control:sync-fix-52211] matches accented ZIP paths and restores collapsed folders after search", () => {
  const entries = ["Café/Re\u0301sume\u0301.txt", "Café/Notes.txt"].map((path) => ({
    path,
    name: path.split("/").at(-1) ?? path,
    isDirectory: false,
    sizeBytes: 0,
    mimeType: "text/plain",
    bytes: new Uint8Array(0),
  }));
  const tree = buildZipTree(entries);
  const collapsed = new Set(["Café"]);
  const paths = (query: string) =>
    flattenZipTree(tree, collapsed, query).map((row) => row.node.path);
  expect(paths(" CAFE/resume ")).toEqual(["Café", "Café/Re\u0301sume\u0301.txt"]);
  expect(paths("nótes")).toEqual(["Café", "Café/Notes.txt"]);
  expect(paths(" ")).toEqual(["Café"]);
});
