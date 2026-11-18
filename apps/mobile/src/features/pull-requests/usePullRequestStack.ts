import { threadPullRequestLinkMode } from "@cocode/client-runtime/thread-pull-request-compatibility";
import type { PullRequestDetail } from "@cocode/contracts";
import { sourceControlClients } from "@cocode/client-runtime/source-control-clients";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useMemo } from "react";
import { useEnvironmentServerConfig, useNavigationThreadShells } from "../../state/entities";
import { pullRequestStackAtom } from "../../state/pull-requests";
import { useEnvironmentQuery } from "../../state/query";
import { savedPullRequestStack } from "./pullRequestStack";
import { pullRequestTarget, type PullRequestParams } from "./usePullRequestDiff";

const NO_HOST_ANSWER = Atom.make(false);

export function usePullRequestStack(params: PullRequestParams, pr: PullRequestDetail | null) {
  const target = pullRequestTarget(params);
  const config = useEnvironmentServerConfig(target.environmentId);
  const threads = useNavigationThreadShells();
  const supported =
    threadPullRequestLinkMode(config?.environment.capabilities) === "multiple" &&
    pr?.capabilities.stacks === true;
  const reference = useMemo(
    () => ({
      ...pullRequestTarget(params).input,
      host:
        params.host ??
        (pr ? sourceControlClients.parseChangeRequestUrl(pr.url)?.link.host : undefined),
    }),
    [params, pr],
  );
  const saved = useMemo(
    () =>
      savedPullRequestStack(
        threads
          .filter((thread) => thread.environmentId === target.environmentId)
          .flatMap((thread) => thread.pullRequests ?? []),
        reference,
      ),
    [threads, target.environmentId, reference],
  );
  const scope = { ...target, input: reference };
  const query = useEnvironmentQuery(supported ? pullRequestStackAtom(scope) : null);
  const hostAnswered = useAtomValue(
    supported ? pullRequestStackAtom.answered(scope) : NO_HOST_ANSWER,
  );
  const stack = query.isSuccess && hostAnswered ? query.data : (query.data ?? saved);
  return {
    ...query,
    stack,
    isFresh: supported && query.isSuccess && !query.isPending && hostAnswered,
    supportsStackActions: supported && pr?.capabilities.stackActions === true,
  };
}

export type PullRequestStackState = ReturnType<typeof usePullRequestStack>;
