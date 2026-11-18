import type { EnvironmentId, ProjectId } from "@cocode/contracts";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";

import { pullRequestPanelReference } from "./usePullRequestDetail";

const INTENT_DELAY_MS = 150;

function useDelayedPullRequestIntent<T>(onIntent: (target: T | null) => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const publish = useStableCallback(onIntent);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- cancelling a browser timer prevents late reads for an unmounted panel
  useEffect(() => () => clearTimeout(timer.current), []);
  return useStableCallback((next: T | null) => {
    clearTimeout(timer.current);
    if (next === null) publish(null);
    else timer.current = setTimeout(() => publish(next), INTENT_DELAY_MS);
  });
}

interface PullRequestIntentTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly host: string;
  readonly repository: string;
  readonly number: number;
}

export function usePullRequestIntentPrefetch(
  isListed: (target: PullRequestIntentTarget) => boolean,
) {
  const [target, setTarget] = useState<PullRequestIntentTarget | null>(null);
  const delayIntent = useDelayedPullRequestIntent(setTarget);
  // A removed row fires no leave event.
  const listed = target !== null && isListed(target);
  if (target !== null && !listed) setTarget(null);
  const query = listed
    ? {
        environmentId: target.environmentId,
        input: pullRequestPanelReference({ ...target, host: target.host.toLowerCase() }),
      }
    : null;
  useEnvironmentQuery(
    query === null
      ? null
      : pullRequestEnvironment.detail({
          ...query,
          input: { ...query.input, allowStale: false },
        }),
  );
  useEnvironmentQuery(query === null ? null : pullRequestEnvironment.activity(query));
  return delayIntent;
}
