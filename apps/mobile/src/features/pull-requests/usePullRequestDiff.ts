import type { ChangeRequestTerminology } from "@cocode/client-runtime/source-control-clients";
import {
  EnvironmentId,
  ProjectId,
  type PullRequestListEntry,
  type PullRequestSummary,
} from "@cocode/contracts";
import { RegistryContext, useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useContext, useLayoutEffect, useMemo, useState } from "react";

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
  const firstPageAtom = composerPullRequests.diff(target);
  const refreshFirstPage = useAtomRefresh(firstPageAtom);
  const { refreshing, onRefresh } = usePullToRefresh(firstPageAtom);
  const [state, setState] = useState<{
    key: string;
    cursor: string | null;
    pages: readonly PullRequestDiffPage[];
  }>({ key, cursor: null, pages: NO_PAGES });
  const cursor = state.key === key ? state.cursor : null;
  const query = useEnvironmentQuery(
    composerPullRequests.diff({
      ...target,
      input: { ...target.input, ...(cursor ? { cursor } : {}) },
    }),
  );
  const loaded = state.key === key ? state.pages : NO_PAGES;
  const pages = query.data ? retainPullRequestDiffPage(loaded, cursor, query.data) : loaded;
  if (state.key !== key || state.pages !== pages) setState({ key, cursor, pages });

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
  const withheldFilesReadable =
    (params.commit !== undefined || expectedHeadSha !== undefined) &&
    pages[0]?.result.withheldFilesReadable === true;
  const withheldResults = useAtomValue(
    composerPullRequests.diffFiles(withheldTarget, withheldPaths),
  );
  const registry = useContext(RegistryContext);
  const withheldFileDiff = (path: string) =>
    composerPullRequests.diff({ ...withheldTarget, input: { ...withheldTarget.input, path } });
  const refreshWithheldFiles = () => {
    for (const path of withheldPaths) registry.refresh(withheldFileDiff(path));
  };
  const loadWithheldFile = (path: string) => {
    if (!withheldFilesReadable) return;
    registry.refresh(withheldFileDiff(path));
    if (!withheldPaths.includes(path))
      setWithheldLoads({ key: withheldScope, paths: [...withheldPaths, path] });
  };
  const withheldRefetching = withheldResults.some((result) => result.waiting);
  const pagesParsed = useMemo(
    () => getCachedPullRequestDiffPages(pages, key, terminology),
    [key, pages, terminology],
  );
  const parsed = useMemo(() => {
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
    return withWithheldFiles(pagesParsed, loads, withheldFilesReadable, withheldScope);
  }, [pagesParsed, withheldPaths, withheldResults, withheldFilesReadable, withheldScope]);
  const patch = useMemo(() => pages.map((page) => page.result.patch).join("\n"), [pages]);
  const nextCursor = pages.at(-1)?.result.nextCursor ?? null;
  const canLoadMore =
    nextCursor !== null && nextCursor !== cursor && !query.isPending && query.error === null;
  const loadMore = () => {
    if (!canLoadMore) return;
    setState({ key, cursor: nextCursor, pages });
  };
  const { error, refresh: refreshPage } = query;
  const refresh = () => {
    if (cursor !== null && error !== null) {
      refreshPage();
      return;
    }
    setState({ key, cursor: null, pages: NO_PAGES });
    refreshFirstPage();
    refreshWithheldFiles();
  };
  const onPullRefresh = () => {
    setState({ key, cursor: null, pages: NO_PAGES });
    onRefresh();
    refreshWithheldFiles();
  };
  return {
    ...query,
    refresh,
    parsed,
    loadWithheldFile,
    withheldRefetching,
    patch,
    nextCursor,
    canLoadMore,
    loadMore,
    refreshing,
    onPullRefresh,
  };
}
