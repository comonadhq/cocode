import { T, useGT } from "gt-react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { NewThreadButton } from "../../components/NewThreadButton";
import { FloatingActionButton } from "../../components/ui/FloatingActionButton";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { homeEmptyContentContainerStyle } from "../home/home-empty-state";
import { workspaceUsesColumns, type WorkspaceTab } from "./workspace/workspace-tabs-state";

export function WorkspaceEmptyDetail(props: {
  readonly tab?: WorkspaceTab | "settings";
  readonly onStartNewTask?: () => void;
  readonly onAddConnection?: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const pullRequests = props.tab === "pullRequests";
  const issues = props.tab === "issues";
  const settings = props.tab === "settings";
  if (props.tab !== undefined && props.tab !== "settings" && !workspaceUsesColumns(props.tab))
    return <View className="flex-1 bg-screen" />;
  return (
    <ScreenContent surface="screen">
      <ScrollView
        testID="workspace-empty-detail-scroll-view"
        contentInsetAdjustmentBehavior="automatic"
        alwaysBounceVertical={false}
        showsVerticalScrollIndicator={false}
        className={Platform.OS === "android" ? "flex-1" : "flex-1 bg-screen"}
        contentContainerStyle={homeEmptyContentContainerStyle({
          paddingTop: 24,
          paddingBottom: Platform.OS === "ios" ? 24 : Math.max(insets.bottom, 24),
          paddingLeft: 40,
          paddingRight: 40,
        })}
      >
        {props.onAddConnection ? (
          <View className="w-full max-w-[430px]">
            <EmptyState
              title={gt`No environments connected`}
              detail={gt`Add an environment to load projects and start coding sessions.`}
              variant="plain"
              action={
                <FloatingActionButton
                  label={gt`Add environment`}
                  icon="plus"
                  variant="extended"
                  tone="primary"
                  onPress={props.onAddConnection}
                />
              }
            />
          </View>
        ) : (
          <View className="max-w-[360px] items-center gap-3">
            <SymbolView
              name="sidebar.left"
              size={34}
              tintColorClassName="accent-icon-subtle"
              type="hierarchical"
            />
            <Text className="text-center text-xl font-cocode-bold">
              {settings
                ? gt`Select a setting`
                : pullRequests
                  ? gt`Select a pull request`
                  : issues
                    ? gt`Select an issue`
                    : gt`Select a thread`}
            </Text>
            <Text className="text-center text-base text-foreground-muted">
              {settings
                ? gt`Choose a page from the sidebar.`
                : pullRequests
                  ? gt`Choose a pull request from the sidebar to review it.`
                  : issues
                    ? gt`Choose an issue from the sidebar to read it.`
                    : Platform.OS === "android"
                      ? gt`Choose a thread from the sidebar or start a new thread.`
                      : gt`Choose a thread from the sidebar or start a new task.`}
            </Text>
            {props.onStartNewTask && !pullRequests && !issues && !settings ? (
              Platform.OS === "android" ? (
                <NewThreadButton extended className="mt-2" onPress={props.onStartNewTask} />
              ) : (
                <Pressable
                  accessibilityRole="button"
                  className="mt-2 flex-row items-center gap-2 rounded-full bg-primary px-5 py-3 active:opacity-70"
                  onPress={props.onStartNewTask}
                >
                  <Text className="text-base font-cocode-bold text-primary-foreground">
                    <T>New thread</T>
                  </Text>
                </Pressable>
              )
            ) : null}
          </View>
        )}
      </ScrollView>
    </ScreenContent>
  );
}
