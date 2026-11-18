import type { PullRequestRef } from "@cocode/contracts";

export function pullRequestDiffQueryInput(
  reference: PullRequestRef,
  headSha: string | undefined,
  commit: string | null = null,
) {
  if (commit !== null) return { ...reference, commit };
  if (headSha !== undefined) return { ...reference, cacheHeadSha: headSha };
  return reference;
}
