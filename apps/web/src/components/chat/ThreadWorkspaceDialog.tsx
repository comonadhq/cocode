import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@cocode/client-runtime/errors";
import { scopeProjectRef } from "@cocode/client-runtime/environment";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import type { ScopedThreadRef, ThreadWorkspaceDestination } from "@cocode/contracts";
import { foldSearchText } from "@cocode/shared/path";
import { FolderXIcon, SearchIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useProject, useProjects, useThreadShell } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import {
  canMoveThreadWorkspaceAtom,
  closeThreadWorkspaceDialog,
  openThreadWorkspaceDialog,
  threadWorkspaceDialogAtom,
  type ThreadWorkspaceDialogRequest,
} from "../../state/threadWorkspace";
import { useAtomCommand } from "../../state/use-atom-command";
import { DialogWindow } from "../DialogWindow";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Radio, RadioGroup } from "../ui/radio-group";
import { textDirection } from "~/textDirection";
import { toastManager } from "../ui/toast";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";

export function MissingWorkspaceWarning({
  thread,
  path,
  changeProject,
  canMove,
  checking,
  onCheck,
}: {
  readonly thread: ScopedThreadRef;
  readonly path: string;
  readonly changeProject: boolean;
  readonly canMove: boolean;
  readonly checking: boolean;
  readonly onCheck: () => void;
}) {
  return (
    <div className="chat-content-lane py-3">
      <Alert variant="warning" size="compact" controlAlignment="first-line">
        <FolderXIcon />
        <AlertTitle>Workspace folder missing</AlertTitle>
        <AlertDescription>
          <code className="break-all">{path}</code>
          <div className="flex flex-wrap gap-1.5">
            {canMove ? (
              <>
                <Button
                  size="xs"
                  onClick={() =>
                    openThreadWorkspaceDialog(
                      thread,
                      changeProject ? "project-directory" : "directory",
                    )
                  }
                >
                  {changeProject ? "Change project folder" : "Choose folder"}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => openThreadWorkspaceDialog(thread, "scratch")}
                >
                  Continue without project
                </Button>
              </>
            ) : null}
            <Button size="xs" variant="ghost" disabled={checking} onClick={onCheck}>
              {checking ? "Checking…" : "Check again"}
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    </div>
  );
}

export function ThreadWorkspaceDialogHost() {
  const request = useAtomValue(threadWorkspaceDialogAtom);
  return request === null ? null : (
    <DialogWindow key={request.id} onWindowClosed={() => closeThreadWorkspaceDialog(request)}>
      <ThreadWorkspaceDialog request={request} />
    </DialogWindow>
  );
}

function ThreadWorkspaceDialog({ request }: { readonly request: ThreadWorkspaceDialogRequest }) {
  const { thread, mode } = request;
  const shell = useThreadShell(thread);
  const current = useProject(shell ? scopeProjectRef(thread.environmentId, shell.projectId) : null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const query = foldSearchText(search.trim());
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === thread.environmentId &&
      !project.archivedAt &&
      !project.isScratch &&
      (project.id !== shell?.projectId || shell.worktreePath !== null) &&
      (query === "" ||
        foldSearchText(project.title).includes(query) ||
        foldSearchText(project.workspaceRoot).includes(query)),
  );
  const move = useAtomCommand(projectEnvironment.moveThreadWorkspace, { reportFailure: false });
  const permitted = useAtomValue(canMoveThreadWorkspaceAtom(thread.environmentId));
  const [selection, setSelection] = useState(
    request.projectId === undefined ? "" : `project:${request.projectId}`,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source = shell?.worktreePath ?? current?.workspaceRoot;
  const close = () => closeThreadWorkspaceDialog(request);
  const showScratch = query === "" && !current?.isScratch;
  const selectedProject = projects.find((project) => `project:${project.id}` === selection);
  const target: ThreadWorkspaceDestination | null =
    mode === "scratch" || (showScratch && selection === "scratch")
      ? { type: "scratch" }
      : selectedProject === undefined
        ? null
        : { type: "project", projectId: selectedProject.id };
  const submit = async () => {
    if (target === null || pending || !permitted) return;
    setPending(true);
    setError(null);
    const result = await move({
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, target },
    });
    setPending(false);
    if (result._tag === "Failure") {
      setError(
        errorDisplayMessage(squashAtomCommandFailure(result)) ?? "Could not change the workspace.",
      );
      return;
    }
    toastManager.add({
      type: "success",
      title: "Thread workspace updated",
    });
    close();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogPopup
        className="max-h-[min(36rem,80dvh)]"
        initialFocus={(openType) =>
          openType === "touch" ? true : (searchInputRef.current ?? true)
        }
        showCloseButton={!pending}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>
            {mode === "scratch" ? "Continue without project" : "Move thread to project"}
          </DialogTitle>
          <DialogDescription>
            {mode === "scratch"
              ? "This thread will continue in a No project folder. Its conversation stays here."
              : "The conversation stays with the thread. Files stay in their current folder."}
          </DialogDescription>
          {mode === "project" ? (
            <InputGroup>
              <InputGroupAddon>
                <SearchIcon aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                ref={searchInputRef}
                type="text"
                role="searchbox"
                enterKeyHint="search"
                aria-label="Search projects"
                placeholder="Search projects"
                value={search}
                onValueChange={setSearch}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || event.defaultPrevented) return;
                  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                  const composing = event.nativeEvent.isComposing || event.keyCode === 229;
                  if (!composing && !search && !event.repeat) return;
                  event.stopPropagation();
                  if (composing) return;
                  event.preventDefault();
                  setSearch("");
                }}
                disabled={pending}
              />
            </InputGroup>
          ) : null}
        </DialogHeader>
        <DialogPanel>
          <form
            id="thread-workspace-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
            className="space-y-4"
          >
            {mode === "project" && source ? (
              <div className="space-y-1 text-sm">
                <div className="font-medium">Current folder</div>
                <code className="block break-all text-xs text-muted-foreground">{source}</code>
              </div>
            ) : null}
            {mode === "project" && (projects.length > 0 || showScratch) ? (
              <RadioGroup
                aria-label="Destination project"
                value={target ? selection : ""}
                onValueChange={(value) => {
                  if (typeof value === "string") setSelection(value);
                }}
                disabled={pending}
              >
                {projects.map((project) => (
                  <label
                    key={project.id}
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3"
                  >
                    <Radio value={`project:${project.id}`} />
                    <span className="min-w-0">
                      <span
                        dir={textDirection(project.title)}
                        className="block text-sm font-medium"
                      >
                        {project.title}
                      </span>
                      <span className="block break-all font-mono text-xs text-muted-foreground">
                        {project.workspaceRoot}
                      </span>
                    </span>
                  </label>
                ))}
                {showScratch ? (
                  <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3">
                    <Radio value="scratch" />
                    <span className="text-sm font-medium">No project</span>
                  </label>
                ) : null}
              </RadioGroup>
            ) : null}
            {mode === "project" && projects.length === 0 && !showScratch ? (
              <p role="status" className="text-sm text-muted-foreground">
                No matching projects.
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={close} disabled={pending}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="thread-workspace-form"
            disabled={pending || !permitted || target === null}
          >
            {pending ? "Saving…" : mode === "scratch" ? "Continue" : "Move thread"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
