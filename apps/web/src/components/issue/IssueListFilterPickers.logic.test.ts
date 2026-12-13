import { describe, expect, it } from "vite-plus/test";

import { issueFilterLabelChoices, type IssueLabelChoice } from "./IssueListFilterPickers.logic";

const KNOWN_LABELS: ReadonlyArray<IssueLabelChoice> = [
  { name: "bug", description: "Something is broken", color: "d73a4a" },
  { name: "docs", description: "Documentation updates", color: "0075ca" },
];

describe("issueFilterLabelChoices", () => {
  it("[control:sync-name-search-51603] hides a selected label the search does not match, and keeps a matching one's color", () => {
    expect(issueFilterLabelChoices(KNOWN_LABELS, ["bug"], "docs")).toEqual([KNOWN_LABELS[1]]);
    expect(issueFilterLabelChoices(KNOWN_LABELS, ["bug"], "zzzz")).toEqual([]);
    expect(issueFilterLabelChoices(KNOWN_LABELS, ["bug"], "broken")).toEqual([KNOWN_LABELS[0]]);
    const label = { name: "Résumé", description: "が", color: "7f7fff" };
    expect(issueFilterLabelChoices([label], [], "resume")).toEqual([label]);
    expect(issueFilterLabelChoices([label], [], "か")).toEqual([]);
  });
});
