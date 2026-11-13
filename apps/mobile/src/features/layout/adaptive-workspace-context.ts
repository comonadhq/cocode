import type { WorkspaceTab } from "./workspace/workspace-tabs-state";
import { createContext, use } from "react";
import type { InspectorContent } from "./inspector-panes";
import type { WorkspaceDetail, WorkspaceDetailSheet } from "./workspace/workspace-detail-selection";
import {
  deriveFileInspectorPaneLayout,
  deriveLayout,
  deriveWorkspacePaneLayout,
  type FileInspectorPaneLayout,
  type Layout,
  type WorkspacePaneLayout,
} from "../../lib/layout";

export interface AdaptiveWorkspaceActions {
  readonly startNewTask: () => void;
  /** Use `useSelectWorkspaceDetail`, which also works outside the layout. */
  readonly selectDetail?: (detail: WorkspaceDetail, sheet?: WorkspaceDetailSheet) => void;
  readonly registerWorkspaceInspector: (
    content: InspectorContent,
    routeKey: string | undefined,
    revealKey?: string,
  ) => () => void;
  readonly setPrimarySidebarSearchQuery: (query: string) => void;
  readonly showInspector: () => void;
  readonly toggleAuxiliaryPane: () => void;
  readonly togglePrimarySidebar: () => void;
  readonly revealPrimarySidebar: () => void;
  readonly setPrimarySidebarVisible: (visible: boolean) => void;
  /** Opens a workspace tab with its list and, with columns, the page it last showed. */
  readonly openWorkspaceTab: (
    tab: WorkspaceTab | "settings",
    options?: { readonly columns?: boolean },
  ) => void;
  readonly setAuxiliaryPaneWidth: (width: number) => void;
  readonly setNativeInspectorWidth: (width: number) => void;
}

interface AdaptiveWorkspaceLayoutValue extends AdaptiveWorkspaceActions {
  readonly layout: Layout;
  readonly nativeInspectorWidth: number;
  readonly workspacePageWidth?: number | null;
}

interface WorkspacePaneStateValue {
  readonly panes: WorkspacePaneLayout;
  readonly fileInspector: FileInspectorPaneLayout;
  readonly primarySidebarSearchQuery: string;
  readonly sidebarToggleable: boolean;
  /**
   * Whether the sidebar shows in each orientation, where it floats over the content in portrait
   * (the unfolded Duo). The native split switches between them as a rotation starts.
   */
  readonly sidebarByOrientation: { readonly landscape: boolean; readonly portrait: boolean } | null;
}

const compactLayout = deriveLayout({ width: 0, height: 0 });
const compactPanes = deriveWorkspacePaneLayout({
  layout: compactLayout,
  viewportWidth: 0,
  primarySidebarPreferredVisible: true,
  auxiliaryPanePreferredVisible: true,
});
const compactFileInspector = deriveFileInspectorPaneLayout({
  layout: compactLayout,
  viewportWidth: 0,
});
export const AdaptiveWorkspaceContext = createContext<AdaptiveWorkspaceLayoutValue>({
  layout: compactLayout,
  startNewTask: () => undefined,
  registerWorkspaceInspector: () => () => undefined,
  setPrimarySidebarSearchQuery: () => undefined,
  showInspector: () => undefined,
  toggleAuxiliaryPane: () => undefined,
  togglePrimarySidebar: () => undefined,
  revealPrimarySidebar: () => undefined,
  setPrimarySidebarVisible: () => undefined,
  openWorkspaceTab: () => undefined,
  setAuxiliaryPaneWidth: () => undefined,
  nativeInspectorWidth: 0,
  setNativeInspectorWidth: () => undefined,
});
export const WorkspacePaneStateContext = createContext<WorkspacePaneStateValue>({
  panes: compactPanes,
  fileInspector: compactFileInspector,
  primarySidebarSearchQuery: "",
  sidebarToggleable: false,
  sidebarByOrientation: null,
});

export function useAdaptiveWorkspaceLayout(): AdaptiveWorkspaceLayoutValue {
  return use(AdaptiveWorkspaceContext);
}

export function useWorkspacePaneState(): WorkspacePaneStateValue {
  return use(WorkspacePaneStateContext);
}
