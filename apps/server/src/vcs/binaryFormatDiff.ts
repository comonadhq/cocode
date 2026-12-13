import { CHECKPOINT_DIFF_TRUNCATED_MARKER } from "@cocode/contracts";
import { filePreviewKind, type FilePreviewKind } from "@cocode/shared/filePreview";

const BINARY_FILE_KINDS: ReadonlySet<FilePreviewKind> = new Set([
  "pdf",
  "image",
  "video",
  "audio",
  "font",
  "archive",
  "sqlite",
  "docx",
  "xlsx",
  "pptx",
  "odt",
  "ods",
  "odp",
  "epub",
]);

export function isBinaryFormat(path: string): boolean {
  return BINARY_FILE_KINDS.has(filePreviewKind({ name: path })) && !/\.svg$/i.test(path);
}

function collapseFilePatch(section: string): string {
  if (!section.startsWith("diff --git ")) return section;
  const hunk = section.indexOf("\n@@");
  const header = hunk === -1 ? section : section.slice(0, hunk);
  const paths = /^--- (.+)\n\+\+\+ (.+)$/m.exec(header);
  const oldPath = paths?.[1]?.replace(/\t$/, "");
  const newPath = paths?.[2]?.replace(/\t$/, "");
  if (!paths || !oldPath || !newPath) return section;
  const path = newPath === "/dev/null" ? oldPath : newPath;
  if (!isBinaryFormat(path.replace(/^"|"$/g, ""))) return section;
  return (
    section.slice(0, paths.index) +
    `Binary files ${oldPath} and ${newPath} differ` +
    (section.endsWith("\n") ? "\n" : "")
  );
}

export function collapseBinaryFormatPatches(output: string): string {
  if (!output.includes("\n+++ ")) return output;
  const marker = output.endsWith(CHECKPOINT_DIFF_TRUNCATED_MARKER)
    ? CHECKPOINT_DIFF_TRUNCATED_MARKER
    : "";
  const patch = output.slice(0, output.length - marker.length);
  return (
    patch
      .split(/(?=^diff --git )/m)
      .map(collapseFilePatch)
      .join("") + marker
  );
}
