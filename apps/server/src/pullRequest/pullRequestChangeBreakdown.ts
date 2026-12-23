import type { PullRequestChangeBreakdown } from "@cocode/contracts/pullRequest";
import { summarizeChangedFiles } from "@cocode/shared/changedFileKind";
import type { ProviderFileStats } from "@cocode/source-control-core/server/PullRequestProvider";

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}
