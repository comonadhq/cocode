import { scopeThreadRef } from "@cocode/client-runtime/environment";
import { EnvironmentId, MessageId, ThreadId } from "@cocode/contracts";
import { countThreadSearchOccurrences } from "@cocode/shared/threadSearch";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  attachThreadFindTimeline,
  closeThreadFind,
  findForMessageMatch,
  openThreadFind,
  openThreadFindOnQuery,
  retainThreadFindForRoute,
  setThreadFindQuery,
  useThreadFindStore,
} from "./threadFindStore";

const threadRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-1"));
const otherRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-2"));
const threadKey = "env-1:thread-1";

function setup() {
  closeThreadFind();
  const navigate = vi.fn();
  const readPosition = vi.fn(() => ({ entryId: "entry-9", occurrence: 1 }));
  return { navigate, readPosition, timeline: { threadKey, navigate, readPosition } };
}

describe("thread find store", () => {
  it("keeps both visible timelines when hosts use the same thread id", () => {
    const { timeline, navigate } = setup();
    const remote = { ...timeline, threadKey: "env-2:thread-1", navigate: vi.fn() };
    using stack = new DisposableStack();
    stack.defer(attachThreadFindTimeline(timeline));
    const detachRemote = attachThreadFindTimeline(remote);
    stack.defer(detachRemote);
    openThreadFind(threadKey);
    openThreadFind(remote.threadKey);
    expect([navigate.mock.calls.length, remote.navigate.mock.calls.length]).toEqual([1, 1]);
    detachRemote();
    openThreadFind(threadKey);
    openThreadFind(remote.threadKey);
    expect([navigate.mock.calls.length, remote.navigate.mock.calls.length]).toEqual([2, 1]);
  });

  it("restarts an open query from the viewport of the timeline showing the thread", () => {
    const { navigate, readPosition, timeline } = setup();
    const detach = attachThreadFindTimeline(timeline);
    openThreadFind(threadKey);
    // Opening find is manual navigation; reopening it is not.
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(useThreadFindStore.getState()).toMatchObject({ threadKey, focusRequestId: 1 });

    setThreadFindQuery(threadKey, " needle ");
    expect(readPosition).toHaveBeenLastCalledWith("needle");
    // Opening again refocuses and restarts the search from where the viewport is.
    openThreadFind(threadKey);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(useThreadFindStore.getState()).toMatchObject({
      query: " needle ",
      focusRequestId: 2,
      start: { entryId: "entry-9", occurrence: 1 },
      navigationId: 2,
      requestId: 2,
    });
    detach();
  });

  it("keeps find over Settings and Usage, and closes it on any other route", () => {
    setup();
    openThreadFindOnQuery(threadKey, { query: "x" });
    retainThreadFindForRoute({ modalPage: false, threadRef });
    retainThreadFindForRoute({ modalPage: true, threadRef: null });
    expect(useThreadFindStore.getState()).toMatchObject({ threadKey, query: "x" });

    retainThreadFindForRoute({ modalPage: false, threadRef: otherRef });
    expect(useThreadFindStore.getState()).toMatchObject({ threadKey: null, query: "" });

    openThreadFindOnQuery(threadKey, { query: "x" });
    retainThreadFindForRoute({ modalPage: false, threadRef: null });
    expect(useThreadFindStore.getState().threadKey).toBeNull();
  });
});

describe("findForMessageMatch", () => {
  it("[control:sync-fix-50949] selects the accented phrase instead of the first separate word", () => {
    const snippet = "First deploy the test build. Then deploy Café after approval.";
    expect(findForMessageMatch({ snippet }, "deploy cafe").query).toBe("deploy Café");
  });

  it("[control:sync-text-50461] keeps the last word's decomposed accent in the find a phrase result opens", () => {
    const find = findForMessageMatch({ snippet: "Le Cafe\u0301 ouvert" }, "le cafe");
    expect(find.query).toBe("Le Cafe\u0301");
    expect(countThreadSearchOccurrences("le cafeteria", find.query)).toBe(0);
  });

  it("[control:sync-fix-51611] selects a whole accented word over earlier partial matches", () => {
    for (const before of ["auto", "e\u0301"]) {
      const find = findForMessageMatch(
        { snippet: `resumes, ${before}resume, then Résumé` },
        "resume",
      );
      expect(find.query).toBe("Résumé");
    }
  });

  it("[control:sync-fix-52142-web] starts at the snippet's hit, which the message can hold earlier too", () => {
    const messageId = MessageId.make("message-1");
    const snippet = "…offer décafé, then café with dessert.";
    expect(findForMessageMatch({ snippet, messageId }, "cafe")).toEqual({
      query: "café",
      start: {
        entryId: messageId,
        occurrence: 0,
        near: { before: "…offer décafé, then ", after: " with dessert." },
      },
    });
  });
  it("[control:sync-fix-52263] prefers a word prefix over an earlier occurrence inside a word", () => {
    expect(
      findForMessageMatch({ snippet: "Check autoresume before résumés" }, "resume").query,
    ).toBe("résumé");
  });
  it("[control:sync-fix-52366-web] opens on a word when a message snippet joins separate paragraphs", () => {
    const parted = { snippet: "The alpha bravo update", quality: 1.1 };
    expect(findForMessageMatch(parted, "alpha bravo").query).toBe("alpha");
    expect(findForMessageMatch({ ...parted, quality: 1.25 }, "alpha bravo").query).toBe(
      "alpha bravo",
    );
  });
  it("[control:sync-fix-53011] opens on the longest word the snippet shows when it ends before the longest", () => {
    const cut = "Please fix the sidebar…";
    expect(findForMessageMatch({ snippet: cut }, "fix configuracion").query).toBe("fix");
    expect(findForMessageMatch({ snippet: cut }, "fix sidebar").query).toBe("sidebar");
  });
});
