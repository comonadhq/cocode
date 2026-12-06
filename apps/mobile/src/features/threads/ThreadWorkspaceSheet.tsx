import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@cocode/client-runtime/errors";
import { scopeProjectRef } from "@cocode/client-runtime/environment";
import type { EnvironmentThreadShell } from "@cocode/client-runtime/state/shell";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId, ThreadWorkspaceDestination } from "@cocode/contracts";
import { useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useProject, useProjects, useThreadShell } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { useCanMoveThreadWorkspace, type useMissingWorkspace } from "./useThreadWorkspace";

type WorkspaceTarget = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly mode: "project" | "scratch";
};

export function MissingWorkspaceCard({
  thread,
  workspace,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly workspace: NonNullable<ReturnType<typeof useMissingWorkspace>>;
}) {
  const navigation = useNavigation();
  const canMove = useCanMoveThreadWorkspace(thread);
  const open = (mode: WorkspaceTarget["mode"]) =>
    navigation.navigate("ThreadWorkspace", {
      environmentId: thread.environmentId,
      threadId: thread.id,
      mode,
    });

  return (
    <View className="mb-2 gap-2 rounded-2xl border border-warning-border bg-warning p-3">
      <Text accessibilityRole="alert" className="font-cocode-medium text-warning-foreground">
        Workspace folder missing
      </Text>
      <Text className="font-mono text-xs text-warning-foreground">{workspace.path}</Text>
      {canMove ? (
        <View className="gap-2">
          <Button
            label={workspace.changeProject ? "Change project folder" : "Choose folder"}
            onPress={() =>
              navigation.dispatch(
                StackActions.push("ThreadWorkspaceFolder", {
                  environmentId: thread.environmentId,
                  threadId: thread.id,
                  mode: workspace.changeProject ? "project-directory" : "directory",
                }),
              )
            }
          />
          <Button label="Continue without project" onPress={() => open("scratch")} />
        </View>
      ) : null}
      <Button
        label={workspace.checking ? "Checking…" : "Check again"}
        disabled={workspace.checking}
        tone="text"
        onPress={workspace.check}
      />
    </View>
  );
}

export function ThreadWorkspaceSheet({ route }: StaticScreenProps<WorkspaceTarget>) {
  const { environmentId, threadId, mode } = route.params;
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const thread = useThreadShell({ environmentId, threadId });
  const canMove = useCanMoveThreadWorkspace(thread);
  const current = useProject(thread ? scopeProjectRef(environmentId, thread.projectId) : null);
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      project.archivedAt == null &&
      !project.isScratch &&
      (project.id !== thread?.projectId || thread.worktreePath !== null),
  );
  const move = useAtomCommand(projectEnvironment.moveThreadWorkspace, { reportFailure: false });
  const [selection, setSelection] = useState<Extract<
    ThreadWorkspaceDestination,
    { type: "project" | "scratch" }
  > | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source = thread?.worktreePath ?? current?.workspaceRoot;
  const close = () => navigation.goBack();
  const title = mode === "scratch" ? "Continue without project" : "Move thread to project";
  const target = mode === "scratch" ? ({ type: "scratch" } as const) : selection;
  const submit = async () => {
    if (target === null || pending || !canMove) return;
    setPending(true);
    setError(null);
    const result = await move({ environmentId, input: { threadId, target } });
    setPending(false);
    if (result._tag === "Failure") {
      setError(
        errorDisplayMessage(squashAtomCommandFailure(result)) ?? "Could not change the workspace.",
      );
    } else if (navigation.isFocused()) {
      close();
    }
  };
  const content = (
    <ScrollView
      className="flex-1"
      contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
      contentContainerClassName="gap-4 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) }}
      keyboardShouldPersistTaps="handled"
    >
      <Text className="text-sm text-foreground-secondary">
        {mode === "scratch"
          ? "This thread will continue in a No project folder. Its conversation stays here."
          : "The conversation stays with the thread. Files stay in their current folder."}
      </Text>
      {mode === "project" && source ? (
        <View className="gap-1">
          <Text className="font-cocode-medium">Current folder</Text>
          <Text className="font-mono text-xs text-foreground-secondary">{source}</Text>
        </View>
      ) : null}
      {mode === "project" ? (
        <View className="gap-2">
          {projects.map((project) => {
            const checked = selection?.type === "project" && selection.projectId === project.id;
            return (
              <Pressable
                key={project.id}
                accessibilityRole="radio"
                accessibilityState={{ checked }}
                disabled={pending}
                onPress={() => setSelection({ type: "project", projectId: project.id })}
                className={
                  checked
                    ? "rounded-xl border border-primary bg-subtle p-3"
                    : "rounded-xl border border-subtle-strong p-3"
                }
              >
                <Text className="font-cocode-medium">{project.title}</Text>
                <Text className="font-mono text-xs text-foreground-secondary">
                  {project.workspaceRoot}
                </Text>
              </Pressable>
            );
          })}
          {!current?.isScratch ? (
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ checked: selection?.type === "scratch" }}
              disabled={pending}
              onPress={() => setSelection({ type: "scratch" })}
              className={
                selection?.type === "scratch"
                  ? "rounded-xl border border-primary bg-subtle p-3"
                  : "rounded-xl border border-subtle-strong p-3"
              }
            >
              <Text className="font-cocode-medium">No project</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {error}
        </Text>
      ) : null}
      <Button
        label={mode === "scratch" ? "Continue" : "Move thread"}
        tone="primary"
        onPress={() => void submit()}
        loading={pending}
        disabled={target === null || !canMove}
        fullWidth
      />
    </ScrollView>
  );
  return Platform.OS === "ios" ? (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader presentation="native" title={title} onClose={close} />
      {content}
    </View>
  ) : (
    <View collapsable={false} className="flex-1 bg-header">
      <AppBar sheet title={title} hideBottomBorder onBack={close} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}
