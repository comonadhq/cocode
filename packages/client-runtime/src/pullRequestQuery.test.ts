import { describe, expect, it } from "vite-plus/test";
import {
  applyPullRequestFilterChange,
  parsePullRequestQuery,
  pullRequestMenuFilters,
} from "./pullRequestQuery.ts";

describe("reading qualifiers out of a typed query", () => {
  it("keeps quoted values whole and separates negation", () => {
    expect(parsePullRequestQuery('label:"needs design" -label:wip Fix the parser')).toEqual({
      text: "Fix the parser",
      filters: { labels: [["needs design"]], excludedLabels: ["wip"] },
    });
  });

  it("[control:sync-fix-53046] unwraps quoted search phrases without changing embedded quotes", () => {
    expect(
      ['"fix bug"', '"" docs', 'label:ui "say \\"hi\\"" now', 'role="button"'].map((query) =>
        parsePullRequestQuery(query),
      ),
    ).toEqual([
      { text: "fix bug", filters: {} },
      { text: "docs", filters: {} },
      { text: 'say "hi" now', filters: { labels: [["ui"]] } },
      { text: 'role="button"', filters: {} },
    ]);
  });

  it("makes each label qualifier its own group, so the groups are an AND", () => {
    expect(parsePullRequestQuery("label:bug label:a,b").filters.labels).toEqual([
      ["bug"],
      ["a", "b"],
    ]);
  });

  it("reads the scalar qualifiers in GitHub's own spelling", () => {
    expect(
      parsePullRequestQuery("author:octocat DRAFT:false review:changes_requested status:failure")
        .filters,
    ).toEqual({
      author: "octocat",
      draft: "hide",
      review: "changes-requested",
      checks: "failing",
    });
    expect(parsePullRequestQuery("-draft:true").filters).toEqual({ draft: "hide" });
  });

  it("leaves an unknown value and a stray colon as text, and reads an unknown key as a label", () => {
    const parsed = parsePullRequestQuery("milestone:v2 draft:maybe status: parser");
    expect(parsed.filters).toEqual({ labels: [["milestone:v2"]] });
    expect(parsed.text).toBe("draft:maybe status: parser");
    expect(parsePullRequestQuery("review:constructor checks:__proto__ Status:toString")).toEqual({
      text: "review:constructor checks:__proto__ Status:toString",
      filters: {},
    });
  });

  it("ignores GitHub's own search qualifiers instead of reading them as labels", () => {
    expect(
      parsePullRequestQuery(
        "is:pr state:open archived:false repo:org/repo org:org user:alice sort:updated-desc -repo:org/fork -state:closed fix",
      ),
    ).toEqual({ text: "fix", filters: {} });
    expect(parsePullRequestQuery("type:pr is:open bug")).toEqual(
      parsePullRequestQuery("is:pr is:open bug"),
    );
    expect(parsePullRequestQuery("TYPE:PR bug")).toEqual({ text: "bug", filters: {} });
    expect(parsePullRequestQuery("type:bug -type:pr label:type:pr").filters).toEqual({
      labels: [["type:bug"], ["type:pr"]],
      excludedLabels: ["type:pr"],
    });
  });
});

describe("colon-namespaced labels typed as a search", () => {
  it("reads an unknown key as the label it almost always is", () => {
    expect(parsePullRequestQuery("size:XXL").filters.labels).toEqual([["size:XXL"]]);
    expect(parsePullRequestQuery("vouch:trusted").filters.labels).toEqual([["vouch:trusted"]]);
    expect(parsePullRequestQuery("size:XXL").text).toBe("");
  });

  it("leaves a pasted link alone rather than naming a label after its scheme", () => {
    const parsed = parsePullRequestQuery("https://github.com/pingdotgg/cocode/pull/1");
    expect(parsed.filters.labels).toBeUndefined();
    expect(parsed.text).toBe("https://github.com/pingdotgg/cocode/pull/1");
  });
});

describe("changing a menu filter after typing its qualifier", () => {
  it("[control:sync-fix-50769] replaces conflicting authors without changing other search terms", () => {
    const query = 'author:alice author:bob fix "unfinished';
    expect(applyPullRequestFilterChange(query, {}, { author: "me" })).toEqual({
      query: 'fix "unfinished',
      filters: { author: "me" },
    });
    expect(applyPullRequestFilterChange(query, {}, { draft: "only" })).toEqual({
      query,
      filters: { draft: "only" },
    });
    expect(
      applyPullRequestFilterChange("author:@me fix", { author: "bob" }, { author: "me" }),
    ).toEqual({
      query: "author:@me fix",
      filters: { author: "bob" },
    });
  });

  it("[control:sync-fix-53076] keeps a stored author hidden until conflicting typed authors are cleared", () => {
    const menu = { author: "me" };
    const query = "author:alice author:bob fix";
    const typed = parsePullRequestQuery(query);
    expect(pullRequestMenuFilters(typed, menu).author).toBeUndefined();
    expect(applyPullRequestFilterChange(query, menu, { draft: "only" })).toEqual({
      query,
      filters: { author: "me", draft: "only" },
    });
    expect(applyPullRequestFilterChange(query, menu, { author: "me" })).toEqual({
      query: "fix",
      filters: menu,
    });
    expect(applyPullRequestFilterChange(query, menu, {}, "reset")).toEqual({
      query: "fix",
      filters: {},
    });
    expect(
      pullRequestMenuFilters(parsePullRequestQuery("author:ALICE author:alice"), menu).author,
    ).toBe("ALICE");
  });

  it("shows typed qualifiers in place of the stored menu values", () => {
    expect(
      pullRequestMenuFilters(parsePullRequestQuery("status:success review:none label:bug fix"), {
        checks: "failing",
        draft: "hide",
        labels: [["wip"]],
      }),
    ).toEqual({ checks: "passing", review: "none", draft: "hide", labels: [["wip"]] });
  });
});
