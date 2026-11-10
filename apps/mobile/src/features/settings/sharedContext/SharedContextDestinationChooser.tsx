import { useAtomValue } from "@effect/atom-react";
import { SharedContextPage, type SharedContextFlow } from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts";
import type {
  EnvironmentBindingView,
  ExposureGrant,
  ProjectLink,
} from "@cocode/contracts/sharedContext";
import { AsyncResult, Atom } from "effect/reactivity";
import { useRef, useState } from "react";
import { View, type TextInputInstance } from "react-native";

import { AppText } from "../../../components/ui/AppText";
import { SearchField } from "../../../components/ui/SearchField";
import { useQuietThreadShells } from "../../../state/entities";
import { serverEnvironment } from "../../../state/server";
import { DetailRow, ToggleSwitch, type RunIntent } from "./SharedContextRows";

export const scheduledTaskCandidates = Atom.family((environmentIds: ReadonlyArray<EnvironmentId>) =>
  Atom.make((get) =>
    environmentIds.flatMap((environmentId) =>
      (
        AsyncResult.getOrElse(
          get(serverEnvironment.scheduledTasksLive({ environmentId, input: {} })),
          () => null,
        )?.tasks ?? []
      ).map((task): SharedContextPage.DestinationCandidate => ({
        target: { _tag: "scheduled-task", environmentId, scheduledTaskId: task.id },
        title: task.title,
        localProjectId: task.projectId,
      })),
    ),
  ),
);

export function SharedContextDestinationChooser(props: {
  readonly environments: ReadonlyArray<SharedContextFlow.EnvironmentAccess>;
  readonly accountEnvironments: ReadonlyArray<EnvironmentBindingView>;
  readonly exposures: ReadonlyArray<ExposureGrant>;
  readonly links: ReadonlyArray<ProjectLink>;
  readonly pending: boolean;
  readonly onIntent: RunIntent;
}) {
  const inputRef = useRef<TextInputInstance | null>(null);
  const [query, setQuery] = useState("");
  const threads = useQuietThreadShells();
  const connected = props.environments
    .filter((environment) => environment.connected)
    .map((environment) => environment.environmentId);
  const tasks = useAtomValue(scheduledTaskCandidates(connected));
  const choices = SharedContextPage.chooseDestinations({
    candidates: [
      ...tasks,
      ...threads.map((thread): SharedContextPage.DestinationCandidate => ({
        target: { _tag: "thread", environmentId: thread.environmentId, threadId: thread.id },
        title: thread.title,
        localProjectId: thread.projectId,
      })),
    ],
    environments: props.environments,
    accountEnvironments: props.accountEnvironments,
    exposures: props.exposures,
    links: props.links,
    query,
    cap: SharedContextPage.DESTINATION_CHOICE_CAP,
  });
  return (
    <View className="border-t border-border-subtle">
      <View className="px-4 py-3">
        <SearchField
          inputRef={inputRef}
          accessibilityLabel={SharedContextPage.LABELS.search}
          clearAccessibilityLabel={SharedContextPage.LABELS.clearSearch}
          placeholder={SharedContextPage.LABELS.search}
          value={query}
          onChangeText={setQuery}
        />
      </View>
      {choices.groups.map((group) => (
        <View key={group.environmentId}>
          <AppText
            textRole="footnote"
            className="border-t border-border-subtle px-4 pt-3 font-cocode-medium text-foreground-muted"
          >
            {group.label}
          </AppText>
          {group.options.map((option, index) => (
            <DetailRow
              key={option.key}
              separated={index > 0}
              title={option.label}
              status={option.status}
              notes={[option.kindLabel]}
              accessory={
                <ToggleSwitch
                  toggle={option.sharing}
                  disabled={props.pending}
                  onIntent={props.onIntent}
                />
              }
            />
          ))}
        </View>
      ))}
      {choices.more === null ? null : <DetailRow separated title={choices.more} />}
      {choices.empty === null ? null : <DetailRow separated title={choices.empty} />}
    </View>
  );
}
