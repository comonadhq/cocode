import type {
  NavigationAction,
  ParamListBase,
  PartialState,
  NavigationState,
  Router,
  StackNavigationState,
  CommonNavigationAction,
  StackActionType,
} from "@react-navigation/native";
import { hasProperty } from "effect/Predicate";
import { workspaceRoutesOf } from "../workspace-overlay-routes";

type RootParams = ReactNavigation.RootParamList;

export type WorkspaceDetail =
  | { readonly name: "Thread"; readonly params: RootParams["Thread"] }
  | { readonly name: "PullRequest"; readonly params: RootParams["PullRequest"] }
  | { readonly name: "Issue"; readonly params: RootParams["Issue"] };

export type WorkspaceDetailSheet = {
  readonly name: "PullRequestReviewers";
  readonly params: RootParams["PullRequestReviewers"];
};

const SELECT_WORKSPACE_DETAIL = "SELECT_WORKSPACE_DETAIL";

export interface SelectWorkspaceDetailAction {
  readonly type: typeof SELECT_WORKSPACE_DETAIL;
  readonly payload: { readonly detail: WorkspaceDetail; readonly sheet?: WorkspaceDetailSheet };
}

export function selectWorkspaceDetail(
  detail: WorkspaceDetail,
  sheet?: WorkspaceDetailSheet,
): SelectWorkspaceDetailAction {
  return { type: SELECT_WORKSPACE_DETAIL, payload: sheet ? { detail, sheet } : { detail } };
}

const IDENTITY = {
  Thread: ["environmentId", "threadId"],
  PullRequest: ["environmentId", "projectId", "repository", "number", "host"],
  Issue: ["environmentId", "projectId", "tracker", "host", "scope", "issueKey"],
} as const;

type RouteLike = { readonly name: string; readonly key?: string; readonly params?: object };
type WorkspaceDetailRoute = {
  readonly name: WorkspaceDetail["name"];
  readonly params?: object;
};

function showsDetail(route: RouteLike, detail: WorkspaceDetailRoute) {
  if (route.name !== detail.name) return false;
  const current = route.params;
  const target = detail.params;
  return IDENTITY[detail.name].every(
    (key) =>
      (hasProperty(current, key) ? current[key] : undefined) ===
      (hasProperty(target, key) ? target[key] : undefined),
  );
}

// UIKit pops a card by native Back before the router hears of it, so a row tapped meanwhile
// must not reuse the card on its way out.
let nativelyPoppingRoute: string | null = null;

export function setNativelyPoppingWorkspaceRoute(key: string | null) {
  nativelyPoppingRoute = key;
}

function workspaceDetailState<
  State extends { readonly index: number; readonly routes: readonly RouteLike[] },
>(
  state: State,
  detail: WorkspaceDetailRoute,
  sheet?: WorkspaceDetailSheet,
  popping?: string | null,
) {
  const { workspace } = workspaceRoutesOf(state.routes.slice(0, state.index + 1));
  const leaving = workspace.findIndex((route) => route.key !== undefined && route.key === popping);
  const live = leaving < 0 ? workspace : workspace.slice(0, leaving);
  const home = live.find((route) => route.name === "Home") ?? { name: "Home" };
  const page = live.find((route) => route.name !== "Home" && route.name !== "Settings");
  const reused =
    live.findLast((route) => showsDetail(route, detail)) ??
    (page?.name === detail.name ? page : undefined);
  const routes = [
    home,
    reused ? { ...reused, params: detail.params } : { name: detail.name, params: detail.params },
    ...(sheet ? [sheet] : []),
  ];
  return { ...state, index: routes.length - 1, routes };
}

export function workspaceDetailRouter(
  original: Router<StackNavigationState<ParamListBase>, NavigationAction>,
): Pick<Router<StackNavigationState<ParamListBase>, NavigationAction>, "getStateForAction"> {
  return {
    getStateForAction(
      state,
      action: CommonNavigationAction | StackActionType | SelectWorkspaceDetailAction,
      options,
    ) {
      if (action.type !== SELECT_WORKSPACE_DETAIL) {
        return original.getStateForAction(state, action, options);
      }
      const { detail, sheet } = action.payload;
      const next = workspaceDetailState(state, detail, sheet, nativelyPoppingRoute);
      const reset = { type: "RESET", payload: { ...next, stale: false } };
      return original.getStateForAction(state, reset, options);
    },
  };
}

export function workspaceDetailLinkAction(
  state: PartialState<NavigationState> | NavigationState,
  current?: NavigationState,
): CommonNavigationAction | undefined {
  const pages = state.routes.filter((route) => route.name !== "Home");
  const [page] = pages;
  if (pages.length !== 1 || !page || page.state) return undefined;
  if (page.name !== "Thread" && page.name !== "PullRequest") return undefined;
  const next = workspaceDetailState(
    current ?? { index: 0, routes: [] },
    { name: page.name, params: page.params },
    undefined,
    nativelyPoppingRoute,
  );
  return { type: "RESET", payload: { ...next, stale: true } };
}
