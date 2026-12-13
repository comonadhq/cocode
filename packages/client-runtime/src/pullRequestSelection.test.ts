import { describe, expect, it } from "@effect/vitest";

import {
  emptySelection,
  isSelected,
  matchingPullRequestLabels,
  selectionChanges,
  toggleSelection,
  type SelectionDraft,
} from "./pullRequestSelection.ts";

const host = new Set(["bug"]);
const hostSelected = (key: string) => host.has(key);

function pick(draft: SelectionDraft<string>, key: string) {
  return toggleSelection(draft, key, key, hostSelected(key));
}

describe("pull request selection draft", () => {
  it("collapses several picks into one add and one remove", () => {
    let draft = emptySelection<string>();
    for (const key of ["docs", "bug", "feature", "chore", "chore"]) draft = pick(draft, key);
    expect(isSelected(draft, "bug", true)).toBe(false);
    expect(isSelected(draft, "docs", false)).toBe(true);
    expect(selectionChanges(draft, hostSelected)).toEqual({
      add: ["docs", "feature"],
      remove: ["bug"],
    });
  });
});

it("[control:sync-fix-51927] finds labels by name and description while keeping host order and identities", () => {
  const labels = [
    { name: "Priorité", description: null },
    { name: "ux", description: "Expérience utilisateur" },
    { name: "bug", description: "priorite" },
  ];
  expect(matchingPullRequestLabels(labels, "PRIORITE")).toEqual([labels[0], labels[2]]);
  expect(matchingPullRequestLabels(labels, "expérience")).toEqual([labels[1]]);
  expect(matchingPullRequestLabels(labels, " ux experience ")).toEqual([labels[1]]);
  expect(matchingPullRequestLabels(labels, " ")).toBe(labels);
});
