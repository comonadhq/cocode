import type { NavigationState } from "@react-navigation/native";
import * as Predicate from "effect/Predicate";
import { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import { IssueTrackerKind, type IssueListEntry, type IssueRef } from "@cocode/contracts/issue";

/** Route params that name one issue. Plain strings, so a link can carry them. */
export type IssueParams = {
  readonly environmentId: string;
  readonly projectId: string;
  readonly tracker: string;
  readonly host?: string;
  readonly scope: string;
  readonly issueKey: string;
  /** The list row the issue was opened from, shown until its detail arrives. */
  readonly initialSummary?: IssueListEntry;
  /** The link the issue was opened from, kept with any comment fragment for a failed load. */
  readonly url?: string;
};

export function issueTarget(params: IssueParams) {
  const input: IssueRef = {
    projectId: ProjectId.make(params.projectId),
    tracker: IssueTrackerKind.make(params.tracker),
    ...(params.host ? { host: params.host } : {}),
    scope: params.scope,
    key: params.issueKey,
  };
  return { environmentId: EnvironmentId.make(params.environmentId), input };
}

/** The params without the list row, for the screens an issue opens. */
export function issueIdentity({ initialSummary: _, ...identity }: IssueParams) {
  return identity;
}

/** The identity the Issues tab remembers and the list marks as selected. */
export function issueParamsKey(
  params: Pick<
    IssueParams,
    "environmentId" | "projectId" | "tracker" | "host" | "scope" | "issueKey"
  >,
) {
  return [
    params.environmentId,
    params.projectId,
    params.tracker.toLowerCase(),
    (params.host ?? "").toLowerCase(),
    params.scope.toLowerCase(),
    params.issueKey,
  ].join("\u0000");
}

/** Whether a list row is the selected issue. A key without a host names the issue on its public host. */
export function isSelectedIssueRow(
  selectedKey: string | null | undefined,
  row: Readonly<
    Record<"environmentId" | "projectId" | "tracker" | "host" | "scope" | "key", string>
  >,
) {
  return [row.host, ""].some(
    (host) => selectedKey === issueParamsKey({ ...row, issueKey: row.key, host }),
  );
}

/** The selected issue's key from a route's params, when they name one. */
export function selectedIssueKeyOf(params: object | undefined) {
  return Predicate.isObject(params) &&
    typeof params.environmentId === "string" &&
    typeof params.projectId === "string" &&
    typeof params.tracker === "string" &&
    typeof params.scope === "string" &&
    typeof params.issueKey === "string"
    ? issueParamsKey({
        environmentId: params.environmentId,
        projectId: params.projectId,
        tracker: params.tracker,
        scope: params.scope,
        issueKey: params.issueKey,
        ...(typeof params.host === "string" ? { host: params.host } : {}),
      })
    : null;
}

/** The issue the detail pane shows, for marking its row in the Android sidebar. */
export function selectedIssueKey(state: Pick<NavigationState, "routes" | "index">) {
  for (let index = state.index; index >= 0; index--) {
    const route = state.routes[index];
    if (!route) continue;
    if (route.name === "Home" || !route.name.startsWith("Issue")) return null;
    const key = selectedIssueKeyOf(route.params);
    if (key !== null || route.name === "Issue") return key;
  }
  return null;
}
