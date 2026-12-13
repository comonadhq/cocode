import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { IssueCandidatesSheet } from "./IssueCandidatesSheet";
import { IssueFilterSearchScreen } from "./IssueFilterSearchScreen";
import { issueListFiltersAtom } from "./issueListFilters";

vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ goBack: () => {} }) }));
vi.mock("../../state/issues", () => ({
  useIssueFilterCandidates: () => ({
    labels: [{ name: "ux", description: "Expérience", color: null }],
    assignees: [{ login: "jdoe", name: "José", avatarUrl: null }],
  }),
}));
vi.mock("../pull-requests/PullRequestLabelDot", () => ({ PullRequestLabelDot: () => null }));
vi.mock("../pull-requests/PullRequestPresentation", () => ({ PullRequestAvatar: () => null }));
vi.mock("./IssueCandidatesSheet", () => ({
  IssueCandidatesSheet: ({
    candidates,
    onQueryChange,
  }: ComponentProps<typeof IssueCandidatesSheet>) => (
    <>
      <input onInput={(event) => onQueryChange(event.currentTarget.value)} />
      {candidates.map((candidate) => (
        <span key={candidate.key} aria-selected={candidate.selected}>
          {candidate.title}
        </span>
      ))}
    </>
  ),
}));

it("[control:sync-fix-51661] filters issue labels and people without changing selected names", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  using _mounted = {
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
      vi.unstubAllGlobals();
    },
  };
  registry.set(issueListFiltersAtom, {
    labels: ["Priorité"],
    assignee: { login: "jdoe", name: "José" },
  });
  const show = (kind: "labels" | "assignee") =>
    act(() =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <IssueFilterSearchScreen route={{ params: { kind, scopes: [] } }} />
        </RegistryContext.Provider>,
      ),
    );
  const find = (query: string) => {
    const input = container.querySelector("input");
    if (!input) throw new Error("Missing query");
    act(() => {
      input.value = query;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return Array.from(container.querySelectorAll("span"), (el) => [
      el.textContent,
      el.getAttribute("aria-selected"),
    ]);
  };
  show("labels");
  expect(find(" PRIORITE ")).toEqual([["Priorité", "true"]]);
  expect(find("experience")).toEqual([["ux", "false"]]);
  expect(find("ux exp")).toEqual([]);
  show("assignee");
  expect(find("jose")).toEqual([["jdoe", "true"]]);
  expect(find("jdóe")).toEqual([["jdoe", "true"]]);
});
