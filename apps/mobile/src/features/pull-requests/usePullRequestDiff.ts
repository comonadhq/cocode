import type { ChangeRequestTerminology } from "@cocode/client-runtime/source-control-clients";
import {
  EnvironmentId,
  ProjectId,
  type PullRequestListEntry,
  type PullRequestSummary,
} from "@cocode/contracts";
import { RegistryContext, useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { AsyncResult } from "effect/reactivity";
import { useContext, useLayoutEffect, useMemo, useState } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { composerPullRequests } from "../../state/pull-requests";
import { useEnvironmentQuery } from "../../state/query";
import { usePullToRefresh } from "../../state/use-pull-to-refresh";
import {
  getCachedPullRequestDiffPages,
  retainPullRequestDiffPage,
  withWithheldFiles,
  type PullRequestDiffPage,
  type WithheldFileLoad,
} from "./pullRequestDiffPages";

export type PullRequestParams = {
  readonly environmentId: string;
  readonly projectId: string;
  readonly repository: string;
  readonly number: number;
  readonly host?: string;
  readonly navigationUrl?: string;
  readonly navigationId?: number;
  readonly initialSummary?: PullRequestListEntry | PullRequestSummary;
};

export type PullRequestDiffParams = PullRequestParams & { readonly commit?: string };

/** The pull request a route names, without whatever else arrived on that route. */
export function pullRequestParams(params: PullRequestParams): PullRequestParams {
  return {
    environmentId: params.environmentId,
    projectId: params.projectId,
    repository: params.repository,
    number: params.number,
    ...(params.host === undefined ? {} : { host: params.host }),
    ...(params.navigationUrl === undefined ? {} : { navigationUrl: params.navigationUrl }),
    ...(params.navigationId === undefined ? {} : { navigationId: params.navigationId }),
    ...(params.initialSummary === undefined ? {} : { initialSummary: params.initialSummary }),
  };
}

export function pullRequestTarget(params: PullRequestParams) {
  return {
    environmentId: EnvironmentId.make(params.environmentId),
    input: {
      projectId: ProjectId.make(params.projectId),
      repository: params.repository,
      number: params.number,
      ...(params.host ? { host: params.host } : {}),
    },
  };
}

const NO_PAGES: readonly PullRequestDiffPage[] = [];
const NO_PATHS: readonly string[] = [];

export function usePullRequestDiffEntry(navigation: {
  readonly addListener: (
    type: "transitionStart" | "transitionEnd",
    listener: (event: { readonly data: { readonly closing: boolean } }) => void,
  ) => () => void;
}) {
  const [ready, setReady] = useState(false);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- subscribes to navigator transition events and frames to defer the diff until the opening transition ends
  useLayoutEffect(() => {
    if (ready) return;
    let opening = false;
    let closing = false;
    const finish = () => {
      if (!closing) setReady(true);
    };
    const removeStart = navigation.addListener("transitionStart", ({ data }) => {
      closing = data.closing;
      if (!closing) opening = true;
    });
    const removeEnd = navigation.addListener("transitionEnd", ({ data }) => {
      closing = data.closing;
      if (!closing) finish();
    });
    // Initial and unanimated presentations may have no transition events; let the shell paint first.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (!opening) finish();
      });
    });
    // A missing native completion must not strand the route on its loading state.
    const fallback = setTimeout(finish, 1_000);
    return () => {
      removeStart();
      removeEnd();
      cancelAnimationFrame(frame);
      clearTimeout(fallback);
    };
  }, [navigation, ready]);
  return ready;
}

export function usePullRequestDiff(
  params: PullRequestDiffParams,
  terminology: ChangeRequestTerminology,
  expectedHeadSha?: string,
) {
  const reference = pullRequestTarget(params);
  const target = {
    ...reference,
    input: { ...reference.input, ...(params.commit ? { commit: params.commit } : {}) },
  };
  const key = JSON.stringify(target);
  const generation = useAtomValue(environmentCatalog.sessionGenerationAtom(target.environmentId));
  const firstPageAtom = composerPullRequests.diff(target);
  const firstPage = useAtomValue(firstPageAtom);
  const refreshFirstPage = useAtomRefresh(firstPageAtom);
  const registry = useContext(RegistryContext);
  const { refreshing, onRefresh } = usePullToRefresh(firstPageAtom);
  const [state, setState] = useState<{
    key: string;
    generation: number;
    cursor: string | null;
    pages: readonly PullRequestDiffPage[];
    /** The first page as it stood when a reload was asked for; unset until one is. */
    reloadedFrom?: AsyncResult.AsyncResult<unknown, unknown>;
    staleContinuations?: boolean;
  }>({ key, generation, cursor: null, pages: NO_PAGES });
  const reconnected = state.key === key && state.generation !== generation;
  const sameSession = state.key === key && !reconnected;
  const stored = sameSession ? state.pages : NO_PAGES;
  const cursor = sameSession ? state.cursor : null;
  const reloadedFrom = sameSession ? state.reloadedFrom : undefined;
  const staleContinuations =
    state.key === key && (reconnected || state.staleContinuations === true);
  const pageAtom = (pageCursor: string | null) =>
    composerPullRequests.diff({
      ...target,
      input: { ...target.input, ...(pageCursor ? { cursor: pageCursor } : {}) },
    });
  const query = useEnvironmentQuery(pageAtom(cursor));
  const pageData =
    cursor === null && (!staleContinuations || reloadedFrom !== undefined)
      ? query.data
      : (query.successResult?.value ?? null);
  const restarted =
    cursor !== null &&
    ((firstPage._tag === "Success" &&
      !firstPage.waiting &&
      retainPullRequestDiffPage(stored, null, firstPage.value) !== stored) ||
      (pageData !== null &&
        stored.some((page) => page.cursor === cursor) &&
        retainPullRequestDiffPage(stored, cursor, pageData) !== stored));
  const pages = useMemo(() => {
    if (restarted) return stored.slice(0, 1);
    return pageData ? retainPullRequestDiffPage(stored, cursor, pageData) : stored;
  }, [cursor, pageData, restarted, stored]);
  if (!sameSession || state.pages !== pages)
    setState({
      key,
      generation,
      cursor: restarted ? null : cursor,
      pages,
      reloadedFrom,
      staleContinuations: restarted || staleContinuations,
    });

  const [withheldLoads, setWithheldLoads] = useState<{
    readonly key: string;
    readonly paths: readonly string[];
  }>({ key: "", paths: NO_PATHS });
  const withheldScope = JSON.stringify([key, params.commit ?? expectedHeadSha ?? null]);
  const withheldPaths = withheldLoads.key === withheldScope ? withheldLoads.paths : NO_PATHS;
  const withheldTarget = {
    ...target,
    input: {
      ...target.input,
      ...(params.commit === undefined && expectedHeadSha !== undefined ? { expectedHeadSha } : {}),
    },
  };
  const withheldResults = useAtomValue(
    composerPullRequests.diffFiles(withheldTarget, withheldPaths),
  );
  const withheldFileDiff = (path: string) =>
    composerPullRequests.diff({ ...withheldTarget, input: { ...withheldTarget.input, path } });
  const refreshWithheldFiles = () => {
    for (const path of withheldPaths) registry.refresh(withheldFileDiff(path));
  };
  const withheldFilesReadable =
    (params.commit !== undefined || expectedHeadSha !== undefined) &&
    pages[0]?.result.withheldFilesReadable === true;
  const loadWithheldFile = (path: string) => {
    if (!withheldFilesReadable) return;
    registry.refresh(withheldFileDiff(path));
    if (!withheldPaths.includes(path))
      setWithheldLoads({ key: withheldScope, paths: [...withheldPaths, path] });
  };
  const withheldRefetching = withheldResults.some((result) => result.waiting);
  const loads = new Map<string, WithheldFileLoad>();
  withheldPaths.forEach((path, index) => {
    const result = withheldResults[index];
    if (result === undefined) return;
    loads.set(
      path,
      result._tag === "Failure"
        ? { status: "error" }
        : result._tag === "Success"
          ? { status: "loaded", result: result.value }
          : { status: "loading" },
    );
  });
  const pagesParsed = getCachedPullRequestDiffPages(pages, key, terminology);
  const parsed = withWithheldFiles(pagesParsed, loads, withheldFilesReadable, withheldScope);
  const patch = pages.map((page) => page.result.patch).join("\n");
  const nextCursor = pages.at(-1)?.result.nextCursor ?? null;
  // Pull to refresh starts its refetch a tick later; until then the first page's cursor is the old one.
  const reloadStarting = reloadedFrom !== undefined && firstPage === reloadedFrom;
  const canLoadMore =
    nextCursor !== null &&
    nextCursor !== cursor &&
    !query.isPending &&
    query.error === null &&
    !reloadStarting;
  const loadMore = () => {
    if (!canLoadMore) return;
    // Cursors are page numbers, so a page cached before the reload may hold an older head's lines.
    if (staleContinuations) registry.refresh(pageAtom(nextCursor));
    setState({ key, generation, cursor: nextCursor, pages, reloadedFrom, staleContinuations });
  };
  const reload = (refreshFirst: () => void) => {
    setState({
      key,
      generation,
      cursor: null,
      pages: NO_PAGES,
      reloadedFrom: firstPage,
      staleContinuations: true,
    });
    refreshFirst();
    refreshWithheldFiles();
  };
  return {
    ...query,
    /** Reads the whole diff again from page one, whichever page was showing or had failed. */
    refresh: () => reload(refreshFirstPage),
    /** Reads only the page that failed again, keeping the files already loaded. */
    retry: query.refresh,
    parsed,
    loadWithheldFile,
    withheldRefetching,
    patch,
    nextCursor,
    canLoadMore,
    loadMore,
    refreshing,
    onPullRefresh: () => reload(onRefresh),
  };
}
