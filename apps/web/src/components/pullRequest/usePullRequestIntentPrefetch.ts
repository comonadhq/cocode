import type { EnvironmentId, ProjectId } from "@cocode/contracts";
import { useLayoutEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";

import { pullRequestPanelReference } from "./usePullRequestDetail";

const INTENT_DELAY_MS = 150;

export function useDelayedPullRequestIntent<T>(
  onIntent: (target: T | null) => void,
  scope?: string,
) {
  const timer = useRef<{
    readonly scope: string | undefined;
    readonly handle: ReturnType<typeof setTimeout>;
  } | null>(null);
  const publish = useStableCallback(onIntent);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- the browser timer must stop when its panel scope ends
  useLayoutEffect(() => {
    return () => {
      const pending = timer.current;
      if (pending === null || pending.scope !== scope) return;
      clearTimeout(pending.handle);
      timer.current = null;
    };
  }, [scope]);
  return useStableCallback((next: T | null) => {
    clearTimeout(timer.current?.handle);
    if (next === null) {
      timer.current = null;
      publish(null);
    } else {
      const handle = setTimeout(() => {
        timer.current = null;
        publish(next);
      }, INTENT_DELAY_MS);
      timer.current = { scope, handle };
    }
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
  scope?: string,
) {
  const [target, setTarget] = useState<PullRequestIntentTarget | null>(null);
  const delayIntent = useDelayedPullRequestIntent(setTarget, scope);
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
