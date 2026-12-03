import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  ISSUE_MEMORY_COMMENT_LIMIT,
  ISSUE_MEMORY_DRAFT_LIMIT,
  ISSUE_MEMORY_SOURCE_MAX_BYTES,
  IssueMemoryDraftInput,
  IssueMemoryDraftResult,
} from "./issue.ts";

const decodeDraftInput = Schema.decodeUnknownSync(IssueMemoryDraftInput);
const decodeDraftResult = Schema.decodeUnknownSync(IssueMemoryDraftResult);

const validCoverage = {
  comments: { read: ISSUE_MEMORY_COMMENT_LIMIT, older: true },
  events: true,
  linkedPullRequests: true,
  internalNotes: false,
  linkedThreads: 2,
  truncated: {
    keptBytes: ISSUE_MEMORY_SOURCE_MAX_BYTES,
    totalBytes: ISSUE_MEMORY_SOURCE_MAX_BYTES + 10,
  },
};

describe("issue memory draft contracts", () => {
  it("[control:b02-issue-draft-contract] validates bounds and opt-in internal notes on issue memory drafts", () => {
    const baseInput = decodeDraftInput({
      projectId: "proj-1",
      tracker: "jira",
      host: "acme.atlassian.net",
      scope: "HELP",
      key: "HELP-7",
    });
    expect(baseInput.includeInternalNotes).toBeUndefined();

    const optedIn = decodeDraftInput({
      projectId: "proj-1",
      tracker: "jira",
      host: "acme.atlassian.net",
      scope: "HELP",
      key: "HELP-7",
      includeInternalNotes: true,
    });
    expect(optedIn.includeInternalNotes).toBe(true);

    const drafts = decodeDraftResult({
      _tag: "drafts",
      drafts: [{ statement: "Export workers cap CSV rows at 10k.", certainty: "clear" }],
      coverage: validCoverage,
    });
    expect(drafts._tag).toBe("drafts");

    const unavailable = decodeDraftResult({
      _tag: "unavailable",
      reason: "no-text-generation-model",
    });
    expect(unavailable).toEqual({ _tag: "unavailable", reason: "no-text-generation-model" });

    expect(() =>
      decodeDraftResult({
        _tag: "drafts",
        drafts: [{ statement: "   ", certainty: "clear" }],
        coverage: validCoverage,
      }),
    ).toThrow();

    expect(() =>
      decodeDraftResult({
        _tag: "drafts",
        drafts: Array.from({ length: ISSUE_MEMORY_DRAFT_LIMIT + 1 }, (_, i) => ({
          statement: `Draft ${i}`,
          certainty: "clear" as const,
        })),
        coverage: validCoverage,
      }),
    ).toThrow();

    expect(() =>
      decodeDraftResult({
        _tag: "drafts",
        drafts: [],
        coverage: {
          ...validCoverage,
          comments: { read: ISSUE_MEMORY_COMMENT_LIMIT + 1, older: true },
        },
      }),
    ).toThrow();

    expect(() =>
      decodeDraftResult({
        _tag: "drafts",
        drafts: [],
        coverage: {
          ...validCoverage,
          truncated: {
            keptBytes: ISSUE_MEMORY_SOURCE_MAX_BYTES + 1,
            totalBytes: ISSUE_MEMORY_SOURCE_MAX_BYTES + 10,
          },
        },
      }),
    ).toThrow();
  });
});
