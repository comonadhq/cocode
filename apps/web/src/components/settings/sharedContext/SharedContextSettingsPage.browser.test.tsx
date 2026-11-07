import { SharedContextAccount, createManagedRelaySession } from "@cocode/client-runtime/relay";
import {
  AccountOverview,
  AccountQueryResult,
  ControlReceipt,
  SharedRecord,
  SharedRecordKind,
} from "@cocode/contracts/sharedContext";
import { RegistryContext } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { AsyncResult, type Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import { appAtomRegistry } from "../../../rpc/atomRegistry";
import { Dialog, DialogPopup } from "../../ui/dialog";
import { SharedContextSettingsPage } from "./SharedContextSettingsPage";

type Manager = SharedContextAccount.SharedContextAccountManager;
type ControlResult = Awaited<ReturnType<Manager["control"]["run"]>>;

const relay = vi.hoisted(() => {
  const state: {
    view: Atom.Writable<SharedContextAccount.SharedContextAccountView> | undefined;
    control: (input: Parameters<Manager["control"]["run"]>[1]) => Promise<ControlResult>;
    query: (input: Parameters<Manager["query"]["run"]>[1]) => ReturnType<Manager["query"]["run"]>;
  } = {
    view: undefined,
    control: () => new Promise(() => undefined),
    query: () => new Promise(() => undefined),
  };
  return state;
});

vi.mock(import("../../../cloud/sharedContextState"), async (importOriginal) => {
  const actual = await importOriginal();
  const { Atom } = await import("effect/reactivity");
  const view = Atom.make<SharedContextAccount.SharedContextAccountView>({
    kind: "signed-out",
  }).pipe(Atom.keepAlive);
  relay.view = view;
  return {
    ...actual,
    sharedContextAccount: {
      ...actual.sharedContextAccount,
      viewAtom: view,
      control: { label: "test control", run: (_registry, input) => relay.control(input) },
      query: { label: "test query", run: (_registry, input) => relay.query(input) },
    },
  };
});

const session = createManagedRelaySession({
  accountId: "account-a",
  readClerkToken: async () => null,
});
const claim = "The relay builds its HTTP app once per isolate.";
const memory = Schema.decodeSync(SharedRecord)({
  recordId: "memory-a",
  revision: 1,
  changedAt: 1,
  author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
  body: {
    _tag: "memory",
    scope: { _tag: "personal" },
    claim,
    basis: "repository-observation",
    evidence: [],
  },
});
const candidate = "Run vp run check:changed before every push.";
const suggestion = Schema.decodeSync(SharedRecord)({
  recordId: "review-a",
  revision: 1,
  changedAt: 1,
  author: { _tag: "routine", runId: "run-a", claimEpoch: 1 },
  body: {
    _tag: "review-item",
    reason: "uncertain-conflict",
    scope: { _tag: "personal" },
    candidate,
    sources: [],
    contests: null,
  },
});
const overview = Schema.decodeSync(AccountOverview)({
  accountId: "account-a",
  revision: 4,
  controls: {
    capturePaused: false,
    captureChangedAt: 1,
    routine: {
      enabled: false,
      schedule: { localTime: "03:00", timeZone: "Europe/London" },
      profile: null,
      changedAt: 1,
    },
    exposures: [],
    providerRoots: [],
  },
  sharedProjects: [],
  links: [],
  environments: [],
  runs: [],
  deletions: [],
  suppressions: [],
  pendingRequests: [],
  reviewItems: 0,
  usage: { storedBytes: 6_710_886, limitBytes: 26_214_400, state: "ok" },
});
const applied = Schema.decodeSync(ControlReceipt)({
  actor: "account-a",
  accountRevision: 5,
  outcome: { _tag: "applied", refs: [{ _tag: "controls" }] },
});
const forgetPreview = Schema.decodeSync(AccountQueryResult)({
  _tag: "forget-preview",
  preview: {
    record: { recordId: "memory-a", revision: 1 },
    units: [],
    collateral: [],
    digest: "a".repeat(64),
  },
});

const unexpected = new SharedContextAccount.SharedContextSessionError({
  reason: "unexpected-response",
});

function setup() {
  if (relay.view === undefined) throw new Error("The account view mock did not load.");
  appAtomRegistry.set(relay.view, {
    kind: "ready",
    session,
    sessionKey: "session-a",
    pending: false,
    refreshing: false,
    recordKinds: SharedRecordKind.literals,
    recordsAfter: null,
    importsAfter: null,
    checkedAt: DateTime.makeUnsafe("2026-11-07T09:30:00.000Z"),
    data: {
      overview,
      records: [memory, suggestion],
      nextRecords: null,
      importGrants: [],
      nextImportGrants: null,
    },
  });
  relay.control = () => Promise.resolve(AsyncResult.success(applied));
  relay.query = () => Promise.resolve(AsyncResult.success(forgetPreview));
}

const renderPage = (outerClosed?: () => void) =>
  render(
    <RegistryContext.Provider value={appAtomRegistry}>
      {outerClosed === undefined ? (
        <SharedContextSettingsPage />
      ) : (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) outerClosed();
          }}
        >
          <DialogPopup aria-label="Settings" showCloseButton={false}>
            <SharedContextSettingsPage />
          </DialogPopup>
        </Dialog>
      )}
    </RegistryContext.Provider>,
    { router: "/settings/shared-context" },
  );

const dialogParts = () =>
  Array.from(
    document.querySelectorAll('[data-slot="dialog-backdrop"], [data-slot="dialog-popup"]'),
    (element) => element.getAttribute("data-slot"),
  );
const limitDialog = () => page.getByRole("dialog", { name: "Archive limit" });
const changeLimit = () => page.getByRole("button", { name: "Change limit" });

it.each([
  {
    outcome: "Cancel",
    close: () => userEvent.click(limitDialog().getByRole("button", { name: "Cancel" })),
  },
  { outcome: "Escape", close: () => userEvent.keyboard("{Escape}") },
  {
    outcome: "success",
    close: async () => {
      await userEvent.click(limitDialog().getByRole("button", { name: "Save limit" }));
      await expect.element(limitDialog()).not.toBeInTheDocument();
    },
  },
])(
  "[control:sc-flow-no-backdrop] SCP-FLOW-1 leaves no backdrop or popup after $outcome",
  async ({ close }) => {
    setup();
    await using _screen = await renderPage();
    await userEvent.click(changeLimit());
    await expect.element(limitDialog()).toBeVisible();

    await close();

    expect(dialogParts()).toEqual([]);
  },
);

it("[control:sc-flow-failed-preview] SCP-FLOW-1 opens no dialog when the preview fails", async () => {
  setup();
  relay.query = () => Promise.resolve(AsyncResult.failure(Cause.fail(unexpected)));
  await using _screen = await renderPage();
  await userEvent.click(page.getByRole("button", { name: `More actions: ${claim}` }));
  await userEvent.click(page.getByRole("menuitem", { name: `Forget: ${claim}` }));

  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  expect(dialogParts()).toEqual([]);
});

it("[control:sc-flow-escape-scope] SCP-FLOW-3 Escape closes only the flow dialog, and not while it saves", async () => {
  setup();
  let finishSave = (_result: ControlResult) => {};
  relay.control = () =>
    new Promise((resolve) => {
      finishSave = resolve;
    });
  const outerClosed = vi.fn();
  await using _screen = await renderPage(outerClosed);
  await userEvent.click(changeLimit());
  await expect.element(limitDialog()).toBeVisible();

  await userEvent.click(limitDialog().getByRole("button", { name: "Save limit" }));
  await userEvent.keyboard("{Escape}");
  await expect.element(limitDialog()).toBeVisible();
  expect(outerClosed).not.toHaveBeenCalled();

  finishSave(AsyncResult.failure(Cause.fail(unexpected)));
  await expect.element(limitDialog().getByText(unexpected.message)).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(limitDialog()).not.toBeInTheDocument();
  expect(outerClosed).not.toHaveBeenCalled();
  expect(dialogParts()).toEqual(["dialog-backdrop", "dialog-popup"]);

  await userEvent.keyboard("{Escape}");
  expect(outerClosed).toHaveBeenCalledTimes(1);
});

it.each([
  {
    opener: "the Change limit button",
    target: changeLimit,
    open: () => userEvent.click(changeLimit()),
    dialog: limitDialog,
  },
  {
    opener: "a row menu",
    target: () => page.getByRole("button", { name: `More actions: ${claim}` }),
    open: async () => {
      await userEvent.click(page.getByRole("button", { name: `More actions: ${claim}` }));
      await userEvent.click(page.getByRole("menuitem", { name: `Forget: ${claim}` }));
    },
    dialog: () => page.getByRole("dialog", { name: "Forget this memory?" }),
  },
])(
  "[control:sc-flow-focus-opener] SCP-FLOW-4 returns focus to $opener",
  async ({ target, open, dialog }) => {
    setup();
    await using _screen = await renderPage();
    await open();
    await expect.element(dialog()).toBeVisible();

    await userEvent.click(dialog().getByRole("button", { name: "Cancel" }));

    await expect.element(dialog()).not.toBeInTheDocument();
    await expect.element(target()).toHaveFocus();
  },
);

it("[control:sc-flow-focus-saved] SCP-FLOW-4 returns focus to a button that saved without a dialog", async () => {
  setup();
  let finishSave = (_result: ControlResult) => {};
  relay.control = () =>
    new Promise((resolve) => {
      finishSave = resolve;
    });
  await using _screen = await renderPage();
  const keep = page.getByRole("button", { name: `Keep current: ${candidate}` });
  await userEvent.click(keep);
  await vi.waitFor(() => expect(document.activeElement).toBe(document.body));

  finishSave(AsyncResult.success(applied));

  await expect.element(keep).toHaveFocus();
});
