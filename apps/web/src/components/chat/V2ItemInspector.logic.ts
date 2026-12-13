import type { OrchestrationV2FileChangeDetail, OrchestrationV2TurnItem } from "@cocode/contracts";
import { turnItemHasDetail } from "@cocode/client-runtime/work-log/item-detail";
import { isHostPath, resolveWorkspaceFilePath } from "@cocode/shared/path";
import { collectToolFilePaths } from "@cocode/shared/toolActivity";

import { formatWorkspaceRelativePath } from "../../filePathDisplay";

export function fileReadNotFoundText(
  item: OrchestrationV2TurnItem,
  output: string | null,
  cwd: string | undefined,
): string | null {
  if (item.type !== "dynamic_tool" || item.status !== "failed") return null;
  const match = /^(File not found:)[ \t]*([^\r\n]+)$/.exec(output?.trim() ?? "");
  const path = match?.[2]?.trim();
  if (!match || !path) return null;
  if (isHostPath(path)) return `${match[1]} ${path}`;

  const paths = collectToolFilePaths({ input: item.input });
  const [inputPath] = paths;
  const relative = path.replaceAll("\\", "/").replace(/^\.\//, "");
  const absoluteInput =
    paths.length === 1 &&
    inputPath &&
    isHostPath(inputPath) &&
    inputPath.replaceAll("\\", "/").endsWith(`/${relative}`)
      ? inputPath
      : undefined;
  const resolvedPath = absoluteInput ?? (cwd ? resolveWorkspaceFilePath(path, cwd) : path);
  return `${match[1]} ${resolvedPath}`;
}

export function formatFileChangeLine(
  change: OrchestrationV2FileChangeDetail,
  workspaceRoot: string | undefined,
): string {
  const path = formatWorkspaceRelativePath(change.path, workspaceRoot);
  const oldPath = change.oldPath
    ? `${formatWorkspaceRelativePath(change.oldPath, workspaceRoot)} → `
    : "";
  const fileType =
    change.fileType || change.mimeType
      ? ` (${[change.fileType, change.mimeType].filter(Boolean).join(", ")})`
      : "";
  return `${change.operation} ${oldPath}${path}${fileType}`;
}

/** The row label already shows a search pattern unless the provider titled the search itself. */
export function fileSearchInspectorShowsPattern(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "file_search" }>,
): boolean {
  const pattern = item.pattern?.trim();
  return Boolean(pattern && item.title && !item.title.includes(pattern));
}

export function fileChangeInspectorPath(
  fileName: string,
  workspaceRoot: string | undefined,
  rowLabel: string | undefined,
  hasOtherDetail: boolean,
) {
  const path = formatWorkspaceRelativePath(fileName, workspaceRoot);
  const label = rowLabel?.trim().replaceAll("\\", "/");
  return hasOtherDetail &&
    label &&
    (fileName.replaceAll("\\", "/") === label || path === label || path.endsWith(`/${label}`))
    ? null
    : path;
}

export function inspectorHasDetail(item: OrchestrationV2TurnItem): boolean {
  return item.type === "file_search"
    ? Boolean(item.results?.length) || fileSearchInspectorShowsPattern(item)
    : turnItemHasDetail(item);
}
