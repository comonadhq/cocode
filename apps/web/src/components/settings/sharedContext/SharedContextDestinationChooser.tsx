import { useAtomValue } from "@effect/atom-react";
import { SharedContextPage, type SharedContextFlow } from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type {
  EnvironmentBindingView,
  ExposureGrant,
  ProjectLink,
} from "@cocode/contracts/sharedContext";
import { CalendarClockIcon, MessageSquareIcon } from "lucide-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type RefObject, useState } from "react";

import { useQuietThreadShells } from "../../../state/entities";
import { environmentAtomList, environmentIdsKey } from "../../../state/environmentAtomList";
import { serverEnvironment } from "../../../state/server";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Switch } from "../../ui/switch";
import { type Origin, useReturnFocus } from "./SharedContextFlowDialog";

const scheduledTaskListsAtom = environmentAtomList(
  "web-shared-context-scheduled-tasks",
  (environmentId) => serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

export function useScheduledTaskCandidates(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlyArray<SharedContextPage.DestinationCandidate> {
  const lists = useAtomValue(scheduledTaskListsAtom(environmentIdsKey(environmentIds)));
  return lists.flatMap((list, index) => {
    const environmentId = environmentIds[index];
    const tasks = AsyncResult.getOrElse(list, () => null)?.tasks ?? [];
    return environmentId === undefined
      ? []
      : tasks.map(
          (task) =>
            ({
              target: { _tag: "scheduled-task", environmentId, scheduledTaskId: task.id },
              title: task.title,
              localProjectId: task.projectId,
            }) satisfies SharedContextPage.DestinationCandidate,
        );
  });
}

export function SharedContextDestinationChooser({
  title,
  description,
  environments,
  connected,
  accountEnvironments,
  exposures,
  links,
  origin,
  onChoose,
  onClose,
}: {
  readonly title: string;
  readonly description: string;
  readonly environments: ReadonlyArray<SharedContextFlow.EnvironmentAccess>;
  readonly connected: ReadonlyArray<EnvironmentId>;
  readonly accountEnvironments: ReadonlyArray<EnvironmentBindingView>;
  readonly exposures: ReadonlyArray<ExposureGrant>;
  readonly links: ReadonlyArray<ProjectLink>;
  readonly origin: RefObject<Origin | null>;
  readonly onChoose: (intent: SharedContextFlow.Intent) => void;
  readonly onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  useReturnFocus(origin);
  const tasks = useScheduledTaskCandidates(connected);
  const threads = useQuietThreadShells();
  const choices = SharedContextPage.chooseDestinations({
    candidates: [
      ...tasks,
      ...threads.map((thread): SharedContextPage.DestinationCandidate => ({
        target: { _tag: "thread", environmentId: thread.environmentId, threadId: thread.id },
        title: thread.title,
        localProjectId: thread.projectId,
      })),
    ],
    environments,
    accountEnvironments,
    exposures,
    links,
    query,
    cap: SharedContextPage.DESTINATION_CHOICE_CAP,
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup finalFocus={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Input
            type="search"
            autoFocus
            aria-label={SharedContextPage.LABELS.search}
            placeholder={SharedContextPage.LABELS.search}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {choices.empty === null ? null : (
            <p role="status" className="text-sm text-muted-foreground">
              {choices.empty}
            </p>
          )}
          {choices.groups.map((group) => (
            <div
              key={group.environmentId}
              role="group"
              aria-label={group.label}
              className="space-y-0.5"
            >
              <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">{group.label}</p>
              {group.options.map((option) => (
                <div key={option.key} className="flex items-center gap-2 px-2 py-1.5 text-sm">
                  {option.kind === "thread" ? (
                    <MessageSquareIcon className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <CalendarClockIcon className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate">{option.label}</p>
                    <p className="text-xs text-muted-foreground">
                      {option.kindLabel} · {option.status.label}
                    </p>
                  </div>
                  <Switch
                    checked={option.sharing.checked}
                    aria-label={option.sharing.name}
                    onCheckedChange={() => onChoose(option.sharing.intent)}
                  />
                </div>
              ))}
            </div>
          ))}
          {choices.more === null ? null : (
            <p role="status" className="text-xs text-muted-foreground">
              {choices.more}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button size="sm" variant="outline" />}>
            {SharedContextPage.LABELS.cancel}
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
