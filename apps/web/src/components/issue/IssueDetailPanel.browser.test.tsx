import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId } from "@cocode/contracts/baseSchemas";
import {
  IssueTrackerKind,
  type IssueDetail,
  type IssueMemoryDraftInput,
  type IssueMemoryDraftResult,
} from "@cocode/contracts/issue";
import {
  AccountId,
  AccountOverview,
  AccountRevision,
  SharedProjectId,
  type ControlReceipt,
  type DirectAccountControlCommand,
} from "@cocode/contracts/sharedContext";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
const defaultDetail = vi.hoisted(() => ({
  tracker: "github",
  host: "github.com",
  scope: "owner/repo",
  key: "7",
  displayKey: "#7",
  title: "Something is broken",
  url: "https://github.com/owner/repo/issues/7",
  author: null,
  state: { category: "open", name: "Open" },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  closedAt: null,
  assignees: [],
  labels: [],
  commentCount: 0,
  projectId: "project-1",
  projectTitle: "Project",
  writable: true,
  capabilities: {
    create: false,
    edit: true,
    comment: false,
    labels: true,
    assignees: true,
    reactions: false,
    templates: false,
    linkedPullRequests: false,
    events: false,
    search: false,
  },
  viewerPermissions: {
    setState: false,
    comment: false,
    edit: true,
    labels: true,
    assignees: true,
  },
  states: [],
  viewer: null,
  body: "",
  comments: [],
  commentsCursor: null,
  events: [],
  linkedPullRequests: [],
})) as unknown as IssueDetail;

const state = vi.hoisted(() => ({
  openLink: vi.fn(async () => {}),
  detail: null as IssueDetail | null,
  detailVersion: 0,
  accountView: { kind: "signed-out" } as Record<string, unknown>,
  draftCalls: [] as Array<IssueMemoryDraftInput>,
  draftResponder: null as
    | ((input: IssueMemoryDraftInput) => IssueMemoryDraftResult | Promise<IssueMemoryDraftResult>)
    | null,
  controlCalls: [] as Array<DirectAccountControlCommand>,
  controlKeys: [] as Array<string | undefined>,
  controlResponder: null as
    | ((command: DirectAccountControlCommand) => ControlReceipt | Promise<ControlReceipt>)
    | null,
  refreshAccount: vi.fn(),
  refreshLists: vi.fn(),
}));

vi.mock(import("~/browser/useOpenLink"), () => ({ useOpenLink: () => state.openLink }));
vi.mock(import("./IssueThreadLinks"), () => ({ IssueThreadLinks: (() => null) as never }));
vi.mock(import("~/cloud/sharedContextState"), async (original) => {
  const { ManagedRelay } = await import("@cocode/client-runtime/relay");
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  return {
    ...actual,
    sharedContextAccount: {
      ...actual.sharedContextAccount,
      accountAtom: Atom.make(() => state.accountView) as never,
      refresh: state.refreshAccount,
      control: {
        label: "mock:shared-context:control",
        run: (
          _registry: unknown,
          input: {
            readonly command: DirectAccountControlCommand;
            readonly idempotencyKey?: string;
          },
        ) =>
          Effect.suspend(() => {
            state.controlCalls.push(input.command);
            state.controlKeys.push(input.idempotencyKey);
            if (state.controlResponder === null) {
              return Effect.die(new Error("Unexpected control call"));
            }
            const response = state.controlResponder(input.command);
            return response instanceof Promise
              ? Effect.tryPromise({
                  try: () => response,
                  catch: (cause) =>
                    new ManagedRelay.ManagedRelaySharedContextError({
                      operation: "control",
                      failure: "relay-unreachable",
                      cause,
                    }),
                })
              : Effect.succeed(response);
          }),
      } as never,
    },
  };
});
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("~/state/issues"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const Cause = await import("effect/Cause");
  const actual = await original();
  const failedAtom = Atom.make(
    AsyncResult.failure(Cause.fail("This tracker has no working credentials.")),
  );
  const candidatesAtom = Atom.make(
    AsyncResult.success({
      labels: [
        { name: "bug", color: "d73a4a", description: null },
        { name: "docs", color: "0075ca", description: "API مفتاح الوصول إلى الخدمة" },
      ],
      assignees: [
        { id: "1", login: "alice", name: null, avatarUrl: null },
        { id: "2", login: "bob", name: null, avatarUrl: null },
      ],
      truncated: false,
    }),
  );
  const allowed = Atom.make(true);
  const makeDetailAtom = () => Atom.make(() => AsyncResult.success(state.detail ?? defaultDetail));
  const detailAtoms = new Map<number, ReturnType<typeof makeDetailAtom>>();
  const detailAtomFor = (version: number) => {
    let atom = detailAtoms.get(version);
    if (atom === undefined) {
      atom = makeDetailAtom();
      detailAtoms.set(version, atom);
    }
    return atom;
  };
  return {
    ...actual,
    refreshIssueLists: state.refreshLists,
    issueEnvironment: {
      ...actual.issueEnvironment,
      detail: (({ input }: { input: { key: string } }) =>
        input.key === "404" ? failedAtom : detailAtomFor(state.detailVersion)) as never,
      candidates: (() => candidatesAtom) as never,
      comment: { ...actual.issueEnvironment.comment, permissionAtom: () => allowed },
      update: { ...actual.issueEnvironment.update, permissionAtom: () => allowed },
      memoryDrafts: {
        label: "mock:issues:memory-drafts",
        permissionAtom: () => allowed,
        run: (_registry: unknown, arg: { readonly input: IssueMemoryDraftInput }) =>
          Effect.suspend(() => {
            state.draftCalls.push(arg.input);
            if (state.draftResponder === null) {
              return Effect.die(new Error("Unexpected memoryDrafts call"));
            }
            const response = state.draftResponder(arg.input);
            return response instanceof Promise
              ? Effect.promise(() => response)
              : Effect.succeed(response);
          }),
      } as never,
    },
  };
});

import { issueEnvironment } from "~/state/issues";
import { sharedContextAccount } from "~/cloud/sharedContextState";
import { RightPanelSheet } from "../RightPanelSheet";
import { IssueDetailPanel } from "./IssueDetailPanel";

const reference = {
  projectId: "project-1" as never,
  tracker: "github" as never,
  scope: "owner/repo",
  key: "7",
};

function setDetail(next: IssueDetail) {
  state.openLink.mockClear();
  state.refreshAccount.mockClear();
  state.refreshLists.mockClear();
  state.draftCalls = [];
  state.controlCalls = [];
  state.controlKeys = [];
  state.draftResponder = null;
  state.controlResponder = null;
  state.accountView = { kind: "signed-out" };
  state.detail = next;
  state.detailVersion += 1;
}

function setComments(comments: IssueDetail["comments"]) {
  setDetail({ ...defaultDetail, comments });
}

const decodeOverview = Schema.decodeSync(AccountOverview);

function makeReadyAccount(accountId: AccountId, sharedProjectId: SharedProjectId) {
  return {
    kind: "ready" as const,
    session: { accountId, relayOrigin: "https://relay.example" },
    partition: { relayOrigin: "https://relay.example", sessionEpoch: 1 },
    overview: decodeOverview({
      accountId,
      revision: 5,
      controls: {
        capturePaused: false,
        captureChangedAt: 1,
        routine: {
          enabled: false,
          schedule: { localTime: "02:00", timeZone: "Europe/London" },
          profile: null,
          changedAt: 1,
        },
        exposures: [],
        providerRoots: [],
      },
      environments: [
        {
          environmentId: EnvironmentId.make("env-1"),
          state: "bound",
          lastSyncedRevision: 1,
        },
      ],
      sharedProjects: [{ sharedProjectId, name: "Core", changedAt: 1 }],
      links: [],
      runs: [],
      pendingRequests: [],
      deletions: [],
      suppressions: [],
      reviewItems: 0,
      usage: { storedBytes: 0, limitBytes: 1_000_000, state: "ok" },
      capabilities: { batchControl: true },
    }),
  };
}

describe("IssueDetailPanel", () => {
  it("opens a standalone tracker's linked pull request at its own URL", async () => {
    const projectId = ProjectId.make("project");
    const linkUrl = "https://github.com/acme/web/pull/7";
    const standaloneDetail: IssueDetail = {
      projectId,
      projectTitle: "Web",
      tracker: IssueTrackerKind.make("linear"),
      host: "linear.app",
      scope: "ENG",
      key: "ENG-42",
      displayKey: "ENG-42",
      title: "Parser error",
      url: "https://linear.app/acme/issue/ENG-42",
      author: null,
      state: { category: "open", name: "Todo" },
      createdAt: "2026-07-02T00:00:00Z",
      updatedAt: "2026-07-02T00:00:00Z",
      closedAt: null,
      assignees: [],
      labels: [],
      commentCount: 0,
      writable: false,
      capabilities: {
        create: false,
        edit: false,
        comment: false,
        labels: false,
        assignees: false,
        reactions: false,
        templates: false,
        linkedPullRequests: true,
        events: false,
        search: false,
      },
      viewerPermissions: {
        setState: false,
        comment: false,
        edit: false,
        labels: false,
        assignees: false,
      },
      viewer: null,
      states: [],
      body: "",
      comments: [],
      commentsCursor: null,
      events: [],
      linkedPullRequests: [
        {
          repository: "acme/web",
          number: 7,
          title: "Fix the parser",
          url: linkUrl,
          state: "open",
          isDraft: false,
          closesIssue: false,
        },
      ],
    };
    setDetail(standaloneDetail);
    await using screen = await render(
      <IssueDetailPanel
        environmentId={EnvironmentId.make("environment")}
        reference={{
          projectId,
          tracker: standaloneDetail.tracker,
          host: standaloneDetail.host,
          scope: standaloneDetail.scope,
          key: standaloneDetail.key,
        }}
        onSelectPullRequest={vi.fn()}
      />,
    );

    await expect
      .element(screen.getByRole("link", { name: /Fix the parser/ }))
      .toHaveAttribute("href", linkUrl);
  });

  it("[control:sync-fix-50027] [control:sync-fix-50567] posts a comment with Ctrl+Enter but keeps the draft when Alt is held", async () => {
    setDetail({
      ...defaultDetail,
      capabilities: { ...defaultDetail.capabilities, comment: true },
      viewerPermissions: { ...defaultDetail.viewerPermissions, comment: true },
    });
    using post = vi.spyOn(issueEnvironment.comment, "run").mockReturnValue(Effect.void);
    await using screen = await render(
      <IssueDetailPanel environmentId={EnvironmentId.make("env-1")} reference={reference} />,
    );
    const comment = screen.getByRole("textbox", { name: "Add a comment" });
    await comment.fill("Keep this draft");
    await userEvent.keyboard("{Control>}{Alt>}{Enter}{/Alt}{/Control}");
    expect(post).not.toHaveBeenCalled();
    expect(state.refreshLists).not.toHaveBeenCalled();
    await expect.element(comment).toHaveValue("Keep this draft");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0]?.[1]).toMatchObject({
      input: { ...reference, body: "Keep this draft" },
    });
    await expect.element(comment).toHaveValue("");
    expect(state.refreshLists.mock.calls).toEqual([[EnvironmentId.make("env-1")]]);
  });

  it("[control:sync-fix-54012] reads a right-to-left issue title in its own direction", async () => {
    const title = "إصلاح تحميل الصور في صفحة الإعدادات (v2)";
    setDetail({ ...defaultDetail, title });
    await using screen = await render(
      <IssueDetailPanel environmentId={EnvironmentId.make("env-1")} reference={reference} />,
    );
    await expect
      .element(screen.getByRole("heading", { level: 2, name: title }))
      .toHaveAttribute("dir", "rtl");
  });

  it("keeps the title draft when Escape dismisses IME candidates", async () => {
    setComments([]);
    const onCloseSheet = vi.fn();
    await using _screen = await render(
      <RightPanelSheet open animationDurationMs={0} onClose={onCloseSheet}>
        <IssueDetailPanel environmentId={EnvironmentId.make("env-1")} reference={reference} />
      </RightPanelSheet>,
    );
    const editTitleButton = page.getByRole("button", { name: "Edit title" });
    await act(() => (editTitleButton.element() as HTMLElement).click());
    const input = page.getByRole("textbox", { name: "Issue title" });
    await input.fill("Draft title");

    for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
        ...composing,
      });
      await act(() => input.element().dispatchEvent(escape));
      expect(onCloseSheet).not.toHaveBeenCalled();
      await expect.element(input).toHaveValue("Draft title");
      expect(escape.defaultPrevented).toBe(false);
    }
    await userEvent.keyboard("{Escape}");
    await expect.element(input).not.toBeInTheDocument();
    expect(onCloseSheet).not.toHaveBeenCalled();
  });
  it("returns focus to Edit title after submitting the title", async () => {
    setComments([]);
    using update = vi.spyOn(issueEnvironment.update, "run").mockReturnValue(Effect.void);
    await using screen = await render(
      <IssueDetailPanel environmentId={EnvironmentId.make("env-1")} reference={reference} />,
    );
    const editTitle = screen.getByRole("button", { name: "Edit title" });
    const input = screen.getByRole("textbox", { name: "Issue title" });
    for (const title of [null, "", "Renamed issue"]) {
      editTitle.element().dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await expect.element(input).toHaveFocus();
      if (title !== null) await userEvent.fill(input, title);
      await userEvent.keyboard("{Enter}");
      await expect.element(input).not.toBeInTheDocument();
      await expect.element(editTitle).toHaveFocus();
    }
    expect(update).toHaveBeenCalledOnce();
    expect(update.mock.calls[0]?.[1]).toMatchObject({ input: { title: "Renamed issue" } });
  });

  it.each([
    { heading: "Something is broken", edit: "Edit title" },
    { heading: "Description", edit: "Edit description" },
  ])("shows $edit while the pointer is over its heading", async ({ heading, edit }) => {
    setComments([]);
    await using _screen = await render(
      <IssueDetailPanel environmentId={"env-1" as never} reference={reference} />,
    );
    const button = page.getByRole("button", { name: edit });
    const reveal = button.element().parentElement!;
    await expect.element(reveal).toHaveStyle({ opacity: "0" });
    await userEvent.hover(page.getByText(heading, { exact: true }));
    await expect.element(reveal).toHaveStyle({ opacity: "1" });
  });

  it("expands a collapsed description when editing starts", async () => {
    setComments([]);
    await using _screen = await render(
      <IssueDetailPanel environmentId={"env-1" as never} reference={reference} />,
    );
    const section = page.getByRole("button", { name: "Description", exact: true });
    await userEvent.click(section);
    await expect.element(section).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(page.getByRole("button", { name: "Edit description" }));
    await expect.element(section).toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByRole("textbox", { name: "Description" })).toBeVisible();
  });

  it("leaves focus and a newly opened editor alone when the title finishes saving", async () => {
    setComments([]);
    const saved = Promise.withResolvers<void>();
    using update = vi
      .spyOn(issueEnvironment.update, "run")
      .mockReturnValue(Effect.promise(() => saved.promise));
    await using screen = await render(
      <IssueDetailPanel environmentId={EnvironmentId.make("env-1")} reference={reference} />,
    );
    const input = screen.getByRole("textbox", { name: "Issue title" });
    const editDescription = screen.getByRole("button", { name: "Edit description" });
    screen
      .getByRole("button", { name: "Edit title" })
      .element()
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await userEvent.fill(input, "Renamed issue");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(update).toHaveBeenCalledOnce());
    const elsewhere = editDescription.element();
    if (elsewhere instanceof HTMLElement) await act(() => elsewhere.focus());

    await act(async () => saved.resolve());
    await expect.element(input).not.toBeInTheDocument();
    await expect.element(editDescription).toHaveFocus();

    // An editor opened after the save was sent stays open and keeps focus.
    const savedAgain = Promise.withResolvers<void>();
    update.mockImplementationOnce(() => Effect.promise(() => savedAgain.promise));
    await userEvent.click(page.getByRole("button", { name: "Edit title" }));
    await userEvent.type(input, " again{Enter}");
    await userEvent.click(editDescription);
    const description = page.getByRole("textbox", { name: "Description" });
    await userEvent.type(description, "Steps");
    await expect.element(input).toBeDisabled();
    await act(async () => savedAgain.resolve());
    await expect.element(input).not.toBeInTheDocument();
    await expect.element(description).toHaveFocus();
    await expect.element(description).toHaveValue("Steps");
  });

  it("keeps a typed description while the title is edited and saved", async () => {
    setComments([]);
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    // Linear puts the title in the issue's URL, so the refresh after a save changes both.
    using update = vi
      .spyOn(issueEnvironment.update, "run")
      .mockReturnValue(Effect.void)
      .mockImplementationOnce(() =>
        Effect.sync(() => {
          state.detail = {
            ...defaultDetail,
            title: "Something is broken again",
            url: `${defaultDetail.url}/again`,
          };
          const detailAtom = issueEnvironment.detail({
            environmentId: EnvironmentId.make("env-1"),
            input: reference,
          });
          registry.refresh(detailAtom);
        }),
      );
    await using _screen = await render(
      <RegistryContext value={registry}>
        <IssueDetailPanel environmentId={EnvironmentId.make("env-1")} reference={reference} />
      </RegistryContext>,
    );
    const title = page.getByRole("textbox", { name: "Issue title" });
    const description = page.getByRole("textbox", { name: "Description" });
    await userEvent.click(page.getByRole("button", { name: "Edit description" }));
    await userEvent.type(description, "Steps to reproduce");

    await userEvent.click(page.getByRole("button", { name: "Edit title" }));
    await expect.element(description).toHaveValue("Steps to reproduce");

    await userEvent.type(title, " again{Enter}");
    await expect.element(title).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { name: "Something is broken again" }))
      .toBeVisible();
    await expect.element(description).toHaveValue("Steps to reproduce");

    await userEvent.click(page.getByRole("button", { name: "Edit title" }));
    await userEvent.type(title, " today");
    await userEvent.click(page.getByRole("button", { name: "Save" }).last());
    await expect.element(description).not.toBeInTheDocument();
    await expect.element(title).toHaveValue("Something is broken again today");
    expect(update.mock.calls.map(([, arg]) => arg)).toEqual([
      expect.objectContaining({ input: { ...reference, title: "Something is broken again" } }),
      expect.objectContaining({ input: { ...reference, body: "Steps to reproduce" } }),
    ]);
  });

  it("keeps an unsent draft and its audience across issues until it posts", async () => {
    const openServiceDeskIssue = (key: string) => {
      setDetail({
        ...defaultDetail,
        tracker: IssueTrackerKind.make("jira"),
        host: "example.atlassian.net",
        scope: "SUP",
        key,
        displayKey: key,
        url: `https://example.atlassian.net/browse/${key}`,
        capabilities: { ...defaultDetail.capabilities, comment: true },
        viewerPermissions: { ...defaultDetail.viewerPermissions, comment: true },
        commentAudiences: true,
      });
      return (
        <IssueDetailPanel
          key={key}
          environmentId={EnvironmentId.make("draft-env")}
          reference={{ ...reference, tracker: IssueTrackerKind.make("jira"), scope: "SUP", key }}
        />
      );
    };
    using post = vi
      .spyOn(issueEnvironment.comment, "run")
      .mockReturnValueOnce(Effect.die(new Error("Try again")))
      .mockReturnValue(Effect.void);
    const body = "The billing portal is available again.";
    await using screen = await render(openServiceDeskIssue("SUP-12"));
    const field = screen.getByRole("textbox", { name: "Add a comment" });
    const send = screen.getByRole("button", { name: "Comment", exact: true });
    const internal = screen.getByRole("button", { name: "Internal note" });
    const reply = screen.getByRole("button", { name: "Reply to customer" });
    await userEvent.fill(field, body);
    await internal.click();
    await page.getByRole("menuitemradio", { name: "Reply to customer" }).click();

    await screen.rerender(openServiceDeskIssue("SUP-13"));
    await expect.element(field).toHaveValue("");
    await expect.element(internal).toBeInTheDocument();

    await screen.rerender(openServiceDeskIssue("SUP-12"));
    await expect.element(field).toHaveValue(body);
    await expect.element(reply).toBeInTheDocument();
    await send.click();
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    await expect.element(send).toBeEnabled();
    await expect.element(field).toHaveValue(body);

    await send.click();
    await expect.element(field).toHaveValue("");
    await expect.element(field).toHaveFocus();
    await expect.element(internal).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1]?.[1]).toMatchObject({ input: { body, audience: "public" } });
  });

  it("Escape cancels the title edit without closing the right panel sheet", async () => {
    setComments([]);
    const onCloseSheet = vi.fn();
    await using _screen = await render(
      <RightPanelSheet animationDurationMs={0} open onClose={onCloseSheet}>
        <IssueDetailPanel environmentId={"env-1" as never} reference={reference} />
      </RightPanelSheet>,
    );
    await act(() =>
      (page.getByRole("button", { name: "Edit title" }).element() as HTMLElement).click(),
    );
    const input = page.getByRole("textbox", { name: "Issue title" });
    await expect.element(input).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    await expect.element(input).not.toBeInTheDocument();
    expect(onCloseSheet).not.toHaveBeenCalled();

    await userEvent.keyboard("{Escape}");
    expect(onCloseSheet).toHaveBeenCalledTimes(1);
  });

  it("[control:b02-issue-draft-ui] opens Memorise, toggles opt-in internal notes, saves once on unlinked project, and retains edited drafts on partial failure", async () => {
    const sharedProjId = SharedProjectId.make("sp-core");
    const accountId = AccountId.make("acct-1");
    setDetail({
      ...defaultDetail,
      tracker: IssueTrackerKind.make("jira"),
      host: "acme.atlassian.net",
      scope: "HELP",
      key: "HELP-7",
      displayKey: "HELP-7",
      capabilities: {
        ...defaultDetail.capabilities,
        internalComments: true,
      },
    });
    state.accountView = makeReadyAccount(accountId, sharedProjId);
    state.draftResponder = (input) => ({
      _tag: "drafts",
      drafts: input.includeInternalNotes
        ? [
            { statement: "Export worker streams 500-row chunks.", certainty: "clear" },
            { statement: "Staging DB pool size is 4.", certainty: "uncertain" },
          ]
        : [{ statement: "Export worker streams 500-row chunks.", certainty: "clear" }],
      coverage: {
        comments: { read: input.includeInternalNotes ? 3 : 2, older: true },
        events: true,
        linkedPullRequests: false,
        internalNotes: input.includeInternalNotes === true,
        linkedThreads: 1,
        truncated: null,
      },
    });
    let saveAttempt = 0;
    state.controlResponder = () => {
      saveAttempt += 1;
      if (saveAttempt === 1) {
        return {
          actor: accountId,
          accountRevision: AccountRevision.make(6),
          outcome: {
            _tag: "batch",
            items: [
              { _tag: "applied", refs: [] },
              { _tag: "rejected", reason: "stale-revision" },
            ],
          },
        };
      }
      return {
        actor: accountId,
        accountRevision: AccountRevision.make(7),
        outcome: {
          _tag: "batch",
          items: [{ _tag: "applied", refs: [] }],
        },
      };
    };

    const jiraRef = {
      projectId: ProjectId.make("project-1"),
      tracker: IssueTrackerKind.make("jira"),
      host: "acme.atlassian.net",
      scope: "HELP",
      key: "HELP-7",
    };

    const registry = AtomRegistry.make();
    using _disposeRegistry = { [Symbol.dispose]: () => registry.dispose() };

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <IssueDetailPanel environmentId={EnvironmentId.make("env-1")} reference={jiraRef} />
      </RegistryContext.Provider>,
    );

    await screen.getByRole("button", { name: "Memorise" }).click();
    await expect
      .element(page.getByText("Read 2 comments (older comments skipped) · 1 linked thread."))
      .toBeInTheDocument();
    expect(state.draftCalls[0]?.includeInternalNotes).toBeUndefined();

    const internalToggle = page.getByRole("switch", { name: "Include internal notes" });
    await expect.element(internalToggle).not.toBeChecked();
    await internalToggle.click();
    await expect
      .element(
        page.getByText(
          "Read 3 comments (older comments skipped) · 1 linked thread · internal notes included.",
        ),
      )
      .toBeInTheDocument();
    expect(state.draftCalls[1]?.includeInternalNotes).toBe(true);

    const linkCheckbox = page.getByRole("checkbox", { name: "Also link this project to Core" });
    await expect.element(linkCheckbox).not.toBeChecked();

    const secondTextarea = page.getByRole("textbox", { name: "Memory 2 statement" });
    await userEvent.fill(secondTextarea, "Staging DB pool size is 4 (verified).");

    await page.getByRole("button", { name: "Save 2 memories" }).click();
    await expect.element(page.getByText(/Saved 1 memories\. 1 failed/)).toBeInTheDocument();
    await expect
      .element(page.getByRole("textbox", { name: "Memory 1 statement" }))
      .toHaveValue("Staging DB pool size is 4 (verified).");

    expect(state.controlCalls).toHaveLength(1);
    expect(state.controlCalls[0]?._tag).toBe("batch-control");

    await page.getByRole("button", { name: "Save 1 memory" }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(state.controlCalls).toHaveLength(2);
    expect(state.refreshAccount).toHaveBeenCalledTimes(2);
  });

  it("drops late Memorise replies after switching accounts or returning to the original account", async () => {
    const sharedProjId = SharedProjectId.make("sp-core");
    const accountA = AccountId.make("acct-a");
    const accountB = AccountId.make("acct-b");
    const draftWith = (statement: string): IssueMemoryDraftResult => ({
      _tag: "drafts",
      drafts: [{ statement, certainty: "clear" }],
      coverage: {
        comments: { read: 1, older: false },
        events: false,
        linkedPullRequests: false,
        internalNotes: false,
        linkedThreads: 0,
        truncated: null,
      },
    });

    setDetail(defaultDetail);
    state.accountView = makeReadyAccount(accountA, sharedProjId);

    let resolveFirstA: ((result: IssueMemoryDraftResult) => void) | null = null;
    let resolveSecondA: ((result: IssueMemoryDraftResult) => void) | null = null;
    let callIndex = 0;
    state.draftResponder = () => {
      callIndex += 1;
      if (callIndex === 1) {
        return new Promise<IssueMemoryDraftResult>((resolve) => {
          resolveFirstA = resolve;
        });
      }
      if (callIndex === 2) {
        return draftWith("Account B memory.");
      }
      return new Promise<IssueMemoryDraftResult>((resolve) => {
        resolveSecondA = resolve;
      });
    };

    const registry = AtomRegistry.make();
    using _disposeRegistry = { [Symbol.dispose]: () => registry.dispose() };

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <IssueDetailPanel environmentId={EnvironmentId.make("env-1")} reference={reference} />
      </RegistryContext.Provider>,
    );

    await screen.getByRole("button", { name: "Memorise" }).click();
    await expect
      .element(page.getByText("Extracting memory drafts from issue history…"))
      .toBeInTheDocument();

    await act(() => {
      state.accountView = makeReadyAccount(accountB, sharedProjId);
      registry.refresh(sharedContextAccount.accountAtom);
    });
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await screen.getByRole("button", { name: "Memorise" }).click();
    await expect
      .element(page.getByRole("textbox", { name: "Memory 1 statement" }))
      .toHaveValue("Account B memory.");

    await act(async () => {
      resolveFirstA?.(draftWith("Stale Account A memory."));
      await Promise.resolve();
    });
    await expect
      .element(page.getByRole("textbox", { name: "Memory 1 statement" }))
      .toHaveValue("Account B memory.");

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await act(() => {
      state.accountView = makeReadyAccount(accountA, sharedProjId);
      registry.refresh(sharedContextAccount.accountAtom);
    });
    await screen.getByRole("button", { name: "Memorise" }).click();
    await expect
      .element(page.getByText("Extracting memory drafts from issue history…"))
      .toBeInTheDocument();

    await act(() => {
      state.accountView = makeReadyAccount(accountB, sharedProjId);
      registry.refresh(sharedContextAccount.accountAtom);
    });
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await act(() => {
      state.accountView = makeReadyAccount(accountA, sharedProjId);
      registry.refresh(sharedContextAccount.accountAtom);
    });
    await act(async () => {
      resolveSecondA?.(draftWith("Resurrected Account A memory."));
      await Promise.resolve();
    });
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("ignores a second synchronous Save click while a Memorise save is already in flight", async () => {
    const sharedProjId = SharedProjectId.make("sp-core");
    const accountId = AccountId.make("acct-1");
    setDetail(defaultDetail);
    state.accountView = makeReadyAccount(accountId, sharedProjId);
    state.draftResponder = () => ({
      _tag: "drafts",
      drafts: [{ statement: "Export worker streams 500-row chunks.", certainty: "clear" }],
      coverage: {
        comments: { read: 1, older: false },
        events: false,
        linkedPullRequests: false,
        internalNotes: false,
        linkedThreads: 0,
        truncated: null,
      },
    });
    let resolveSave: ((receipt: ControlReceipt) => void) | null = null;
    state.controlResponder = () =>
      new Promise<ControlReceipt>((resolve) => {
        resolveSave = resolve;
      });

    const registry = AtomRegistry.make();
    using _disposeRegistry = { [Symbol.dispose]: () => registry.dispose() };

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <IssueDetailPanel environmentId={EnvironmentId.make("env-1")} reference={reference} />
      </RegistryContext.Provider>,
    );

    await screen.getByRole("button", { name: "Memorise" }).click();
    const saveButton = page.getByRole("button", { name: "Save 1 memory" });
    await expect.element(saveButton).toBeInTheDocument();

    const buttonEl = (await saveButton.element()) as HTMLButtonElement;
    await act(() => {
      buttonEl.click();
      buttonEl.click();
    });

    expect(state.controlCalls).toHaveLength(1);

    await act(async () => {
      resolveSave?.({
        actor: accountId,
        accountRevision: AccountRevision.make(6),
        outcome: { _tag: "batch", items: [{ _tag: "applied", refs: [] }] },
      });
      await Promise.resolve();
    });
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("locks draft editing after an ambiguous batch failure and replays the exact original payload", async () => {
    const sharedProjId = SharedProjectId.make("sp-core");
    const accountId = AccountId.make("acct-1");
    setDetail(defaultDetail);
    state.accountView = makeReadyAccount(accountId, sharedProjId);
    state.draftResponder = () => ({
      _tag: "drafts",
      drafts: [
        { statement: "Export worker streams 500-row chunks.", certainty: "clear" },
        { statement: "Retry backoff starts at 2 seconds.", certainty: "uncertain" },
      ],
      coverage: {
        comments: { read: 2, older: false },
        events: false,
        linkedPullRequests: false,
        internalNotes: false,
        linkedThreads: 0,
        truncated: null,
      },
    });
    let attempt = 0;
    state.controlResponder = () => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.reject(new Error("Connection reset before reply"));
      }
      return {
        actor: accountId,
        accountRevision: AccountRevision.make(7),
        outcome: {
          _tag: "batch",
          items: [
            { _tag: "replayed", originalRevision: AccountRevision.make(7) },
            { _tag: "replayed", originalRevision: AccountRevision.make(7) },
          ],
        },
      };
    };

    const registry = AtomRegistry.make();
    using _disposeRegistry = { [Symbol.dispose]: () => registry.dispose() };

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <IssueDetailPanel environmentId={EnvironmentId.make("env-1")} reference={reference} />
      </RegistryContext.Provider>,
    );

    await screen.getByRole("button", { name: "Memorise" }).click();
    await page.getByRole("button", { name: "Save 2 memories" }).click();

    const retryButton = page.getByRole("button", { name: "Retry pending save" });
    await expect.element(retryButton).toBeInTheDocument();
    await expect.element(page.getByRole("checkbox", { name: "Select memory 1" })).toBeDisabled();
    await expect.element(page.getByRole("textbox", { name: "Memory 1 statement" })).toBeDisabled();
    await expect.element(page.getByRole("combobox", { name: "Save destination" })).toBeDisabled();

    await retryButton.click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(state.controlCalls).toHaveLength(2);
    expect(state.controlCalls[1]).toEqual(state.controlCalls[0]);
  });

  it("preserves an ambiguous legacy individual save across closing and reopening Memorise", async () => {
    const sharedProjId = SharedProjectId.make("sp-core");
    const accountId = AccountId.make("acct-1");
    setDetail(defaultDetail);
    const legacyAccount = makeReadyAccount(accountId, sharedProjId);
    state.accountView = {
      ...legacyAccount,
      overview: {
        ...(legacyAccount.overview as Record<string, unknown>),
        capabilities: {},
      },
    };
    let draftAttempt = 0;
    state.draftResponder = () => {
      draftAttempt += 1;
      return {
        _tag: "drafts",
        drafts: [
          {
            statement:
              draftAttempt === 1
                ? "Export worker streams 500-row chunks."
                : "Regenerated wording after reopen.",
            certainty: "clear",
          },
        ],
        coverage: {
          comments: { read: 1, older: false },
          events: false,
          linkedPullRequests: false,
          internalNotes: false,
          linkedThreads: 0,
          truncated: null,
        },
      };
    };
    let controlAttempt = 0;
    state.controlResponder = () => {
      controlAttempt += 1;
      if (controlAttempt === 1) {
        return Promise.reject(new Error("Connection reset before reply"));
      }
      return {
        actor: accountId,
        accountRevision: AccountRevision.make(8),
        outcome: { _tag: "replayed", originalRevision: AccountRevision.make(8) },
      };
    };

    const registry = AtomRegistry.make();
    using _disposeRegistry = { [Symbol.dispose]: () => registry.dispose() };

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <IssueDetailPanel environmentId={EnvironmentId.make("env-1")} reference={reference} />
      </RegistryContext.Provider>,
    );

    await screen.getByRole("button", { name: "Memorise" }).click();
    await page.getByRole("button", { name: "Save 1 memory" }).click();
    await expect
      .element(page.getByRole("button", { name: "Retry pending save" }))
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await screen.getByRole("button", { name: "Memorise" }).click();
    const retryAfterReopen = page.getByRole("button", { name: "Retry pending save" });
    await expect.element(retryAfterReopen).toBeInTheDocument();
    await expect.element(page.getByRole("textbox", { name: "Memory 1 statement" })).toBeDisabled();

    await retryAfterReopen.click();
    expect(state.controlCalls).toHaveLength(2);
    expect(state.controlCalls[1]).toEqual(state.controlCalls[0]);
    expect(state.controlKeys[0]).toBeTruthy();
    expect(state.controlKeys[1]).toBe(state.controlKeys[0]);
    await expect.element(page.getByRole("textbox", { name: "Memory 1 statement" })).toBeEnabled();
  });

  it("lays a mostly right-to-left label description out right to left", async () => {
    setComments([]);
    await using _screen = await render(
      <IssueDetailPanel environmentId={"env-1" as never} reference={reference} />,
    );
    await page.getByRole("combobox", { name: "Change labels" }).click();
    const description = page.getByText("API مفتاح الوصول إلى الخدمة", { exact: true });
    await expect.element(description).toBeVisible();
    expect(getComputedStyle(description.element()).direction).toBe("rtl");
  });

  it("offers the issue on GitHub when it fails to load", async () => {
    await using _screen = await render(
      <IssueDetailPanel
        environmentId={"env-1" as never}
        reference={{ ...reference, host: "github.com", key: "404" }}
        url="https://github.com/owner/repo/issues/404#issuecomment-1"
      />,
    );
    await expect.element(page.getByText("Could not load this issue")).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Open on GitHub" }))
      .toHaveAttribute("href", "https://github.com/owner/repo/issues/404#issuecomment-1");
  });
});
