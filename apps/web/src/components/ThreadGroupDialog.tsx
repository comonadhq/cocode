import { randomUUID } from "../lib/utils";
import { thrownErrorMessage } from "@cocode/client-runtime/errors";
import type { EnvironmentThreadShell } from "@cocode/client-runtime/state/models";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import { threadGroups } from "@cocode/client-runtime/state/thread-groups";
import { filterSidebarV2VisibleThreads } from "./Sidebar.logic";
import { AuthOrchestrationOperateScope, type ThreadGroup } from "@cocode/contracts";
import { ListTreeIcon } from "lucide-react";
import { useState } from "react";
import { create } from "zustand";

import {
  readEnvironmentThreadGroupsEnabled,
  readThreadShells,
  readDelegatedUnderParent,
  useThreadShells,
  useDelegatedUnderParent,
} from "../state/entities";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSummaries } from "../state/presentation";
import { readEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { DialogWindow } from "./DialogWindow";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { toastManager } from "./ui/toast";

type Thread = EnvironmentThreadShell;
type Request =
  | { kind: "add"; threads: readonly Thread[] }
  | { kind: "rename" | "dissolve"; threads: readonly Thread[]; group: ThreadGroup };

const useRequest = create<{ request: (Request & { key: string }) | null }>(() => ({
  request: null,
}));

export function openThreadGroupDialog(request: Request) {
  useRequest.setState({ request: { ...request, key: randomUUID() } });
}

export function ThreadGroupDialogHost() {
  const request = useRequest((s) => s.request);
  if (!request) return null;
  const close = () => {
    if (useRequest.getState().request === request) useRequest.setState({ request: null });
  };
  return (
    <DialogWindow key={request.key} onWindowClosed={close}>
      <ThreadGroupDialog request={request} close={close} />
    </DialogWindow>
  );
}

export function canEditGroupMember(thread: Thread) {
  return (
    readEnvironmentThreadGroupsEnabled(thread.environmentId) &&
    appAtomRegistry
      .get(environmentSummaries.connectedEnvironmentIdsAtom)
      .includes(thread.environmentId) &&
    readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)
  );
}

type GroupChange = { readonly thread: Thread; readonly group: ThreadGroup | null };

export function ungrouped(threads: readonly Thread[]): GroupChange[] {
  return threads.flatMap((thread) => (thread.group ? [{ thread, group: null }] : []));
}

export function joinableGroups(threads: readonly Thread[]): ThreadGroup[] | null {
  if (!threads.every((thread) => readEnvironmentThreadGroupsEnabled(thread.environmentId)))
    return null;
  return [
    ...threadGroups(
      filterSidebarV2VisibleThreads(readThreadShells(), null, readDelegatedUnderParent()),
    ).values(),
  ]
    .flatMap(([first]) => (first?.group ? [first.group] : []))
    .filter((group) => threads.some((thread) => thread.group?.id !== group.id))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

export function useSetThreadGroups() {
  const setGroup = useOrchestrationCommand(threadEnvironment.setGroup, { reportFailure: false });
  return async (changes: readonly GroupChange[]) => {
    if (!changes.every(({ thread }) => canEditGroupMember(thread))) {
      toastManager.add({
        type: "error",
        title: "Thread group unavailable",
        description: "Check each connection and its Thread groups setting before trying again.",
      });
      return;
    }
    const results = await Promise.all(
      changes.map(({ thread, group }) =>
        setGroup({
          environmentId: thread.environmentId,
          input: { threadId: thread.id, group, expectedGroup: thread.group ?? null },
        }),
      ),
    );
    const failed = results.find((result) => result._tag === "Failure");
    if (failed) {
      toastManager.add({
        type: "error",
        title: "Some threads could not be updated",
        description:
          thrownErrorMessage(squashAtomCommandFailure(failed)) ??
          "Check the connection and try again.",
      });
    }
  };
}

function ThreadGroupDialog({ request, close }: { request: Request; close: () => void }) {
  const shells = useThreadShells();
  const all = filterSidebarV2VisibleThreads(shells, null, useDelegatedUnderParent());
  const groups = [...threadGroups(all).values()].flatMap(([first]) =>
    first?.group ? [first.group] : [],
  );
  const [name, setName] = useState(request.kind === "rename" ? request.group.name : "");
  const [busy, setBusy] = useState(false);
  const setGroups = useSetThreadGroups();
  const removing = request.kind === "dissolve";
  const namedGroup =
    request.kind === "add"
      ? groups.find((g) => g.name.toLowerCase() === name.trim().toLowerCase())
      : undefined;

  const apply = async (target: ThreadGroup | null) => {
    setBusy(true);
    const targets =
      request.kind === "add"
        ? request.threads
        : shells.filter(
            (thread) => thread.archivedAt === null && thread.group?.id === request.group.id,
          );
    if (!request.threads.every(canEditGroupMember)) {
      toastManager.add({
        type: "error",
        title: "Thread group unavailable",
        description: "A connection or its settings changed.",
      });
    } else {
      await setGroups(targets.map((thread) => ({ thread, group: target })));
    }
    close();
  };

  const title =
    request.kind === "rename" ? "Rename group" : removing ? "Ungroup threads" : "Add to group";
  const submit = () => {
    if (busy) return;
    if (removing) return void apply(null);
    if (!name.trim()) return;
    void apply(
      request.kind === "rename"
        ? { id: request.group.id, name: name.trim() }
        : (namedGroup ?? { id: randomUUID(), name: name.trim() }),
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <ListTreeIcon className="size-4" />
                {title}
              </span>
            </DialogTitle>
            {removing ? (
              <DialogDescription>Threads stay in their current lists.</DialogDescription>
            ) : null}
          </DialogHeader>
          <DialogPanel>
            {removing ? null : (
              <Input
                aria-label={"Group name"}
                autoFocus
                placeholder={"Group name"}
                value={name}
                maxLength={80}
                onChange={(event) => setName(event.target.value)}
              />
            )}
            {request.kind === "add" && groups.length > 0 ? (
              <div className="mt-3 flex flex-col">
                {groups
                  .filter(
                    (g) =>
                      request.threads.some((t) => t.group?.id !== g.id) &&
                      g.name.toLowerCase().includes(name.trim().toLowerCase()),
                  )
                  .map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      disabled={busy}
                      onClick={() => void apply(g)}
                      className="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent"
                    >
                      <ListTreeIcon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{g.name}</span>
                    </button>
                  ))}
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || (!removing && !name.trim())}>
              {removing
                ? title
                : request.kind === "rename"
                  ? "Save"
                  : namedGroup
                    ? "Add to group"
                    : "Create group"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
