import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId } from "@cocode/contracts";

import { issueListPreferences } from "./issueListPreferences";
import { issuesSearchFromUrl, issueListTargets } from "./issuesSearch.logic";

it.each(["🇬🇧", "👩‍💻", "é"])(
  "[control:sync-fix-50433] keeps %s whole in URL and saved issue filters",
  (grapheme) => {
    const prefix = "a".repeat(201 - grapheme.length);
    const text = prefix + grapheme;
    const full = text.slice(1);
    const filters = {
      who: "all",
      status: "open",
      host: text,
      q: text,
      label: [text, full],
      assignee: full,
    } as const;
    const expected = { ...filters, host: prefix, q: prefix, label: [prefix, full] };
    expect(issuesSearchFromUrl(filters)).toMatchObject(expected);
    expect(issueListPreferences(filters)).toEqual(expected);
  },
);

describe("issueListTargets", () => {
  it("leaves hidden projects out and skips an environment with every project hidden", () => {
    const laptop = EnvironmentId.make("laptop");
    const vps = EnvironmentId.make("vps");
    const projects = [
      { environmentId: laptop, id: ProjectId.make("web") },
      { environmentId: laptop, id: ProjectId.make("api") },
      { environmentId: vps, id: ProjectId.make("docs") },
    ];
    const input = { state: "open" } as const;
    const hidden = [
      [laptop, ProjectId.make("api")],
      [laptop, ProjectId.make("removed")],
      [vps, ProjectId.make("docs")],
    ] as const;
    expect(issueListTargets([laptop, vps], projects, hidden, input)).toEqual([
      { environmentId: laptop, input: { state: "open", excludeProjectIds: ["api"] } },
    ]);
    // Before the project list loads, the saved choice still leaves its projects out.
    expect(issueListTargets([laptop, vps], [], hidden, input)).toEqual([
      { environmentId: laptop, input: { state: "open", excludeProjectIds: ["api", "removed"] } },
      { environmentId: vps, input: { state: "open", excludeProjectIds: ["docs"] } },
    ]);
    expect(issueListTargets([laptop, vps], projects, undefined, input)).toEqual([
      { environmentId: laptop, input },
      { environmentId: vps, input },
    ]);
  });
});
