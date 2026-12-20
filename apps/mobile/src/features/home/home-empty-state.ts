import * as Workspace from "@cocode/client-runtime/state/workspace";

import { mSource } from "gt-react-native";
import type { WorkspaceState } from "../../state/workspaceModel";

export type { HomeEmptyState } from "@cocode/client-runtime/state/workspace";

export function deriveHomeEmptyState(
  catalogState: WorkspaceState,
  projectCount: number,
  resolve = mSource,
) {
  return Workspace.deriveHomeEmptyState(catalogState, projectCount, resolve);
}

/**
 * Centers short empty states inside a scroll container while allowing tall
 * AX3/AX5 text to expand and scroll between the top and bottom clearances.
 */
export function homeEmptyContentContainerStyle(input: {
  readonly paddingTop: number;
  readonly paddingBottom: number;
  readonly paddingLeft: number;
  readonly paddingRight: number;
}) {
  return {
    flexGrow: 1,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    paddingTop: input.paddingTop,
    paddingBottom: input.paddingBottom,
    paddingLeft: input.paddingLeft,
    paddingRight: input.paddingRight,
  };
}
