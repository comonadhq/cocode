import { SharedContextPage, type SharedContextFlow } from "@cocode/client-runtime/relay";
import { memo, useEffect, type ReactNode } from "react";
import { AccessibilityInfo, Platform, View } from "react-native";

import { AppText } from "../../../components/ui/AppText";
import { ControlPill } from "../../../components/ui/ControlPill";
import { Menu } from "../../../components/ui/Menu";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { cn } from "../../../lib/cn";

export type RunIntent = (intent: SharedContextFlow.Intent) => void;

const TONE_TEXT = {
  success: "text-foreground-muted",
  info: "text-foreground-muted",
  neutral: "text-foreground-muted",
  warning: "text-warning-foreground",
  error: "text-danger-foreground",
} as const satisfies Record<SharedContextPage.Tone, string>;

export const StatusLabel = memo(function StatusLabel({
  status,
}: {
  readonly status: SharedContextPage.Status;
}) {
  return (
    <AppText textRole="footnote" className={cn("font-cocode-medium", TONE_TEXT[status.tone])}>
      {status.label}
    </AppText>
  );
});

function useVoiceOverAnnouncement(text: string, live: boolean) {
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- announces live text to VoiceOver, which ignores accessibilityLiveRegion
  useEffect(() => {
    if (live && Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(text);
  }, [text, live]);
}

export const LiveNote = memo(function LiveNote({ text }: { readonly text: string }) {
  useVoiceOverAnnouncement(text, true);
  return (
    <AppText textRole="footnote" accessibilityLiveRegion="polite" className="text-foreground-muted">
      {text}
    </AppText>
  );
});

export const StatusFootnote = memo(function StatusFootnote({ text }: { readonly text: string }) {
  return (
    <AppText textRole="footnote" className="px-2 text-foreground-muted">
      {text}
    </AppText>
  );
});

export const DetailRow = memo(function DetailRow(props: {
  readonly title: string;
  readonly description?: string | null;
  readonly status?: SharedContextPage.Status | null;
  readonly notes?: ReadonlyArray<string | null>;
  readonly leading?: ReactNode;
  readonly accessory?: ReactNode;
  readonly separated?: boolean;
  readonly nested?: boolean;
  readonly live?: boolean;
  readonly children?: ReactNode;
}) {
  useVoiceOverAnnouncement(props.title, props.live === true);
  return (
    <View
      className={cn(
        "min-h-14 gap-3 py-3 pr-4",
        props.nested ? "pl-8" : "pl-4",
        props.separated && "border-t border-border-subtle",
      )}
    >
      <View className="flex-row items-center gap-3">
        {props.leading}
        <View
          className="min-w-0 flex-1 gap-1"
          accessibilityLiveRegion={props.live ? "polite" : undefined}
        >
          <AppText textRole="body" selectable className="text-foreground">
            {props.title}
          </AppText>
          {props.description ? (
            <AppText textRole="footnote" className="text-foreground-muted">
              {props.description}
            </AppText>
          ) : null}
          {props.status ? <StatusLabel status={props.status} /> : null}
          {(props.notes ?? []).map((note) =>
            note === null ? null : (
              <AppText key={note} textRole="footnote" className="text-foreground-muted">
                {note}
              </AppText>
            ),
          )}
        </View>
        {props.accessory}
      </View>
      {props.children ? <View className="flex-row flex-wrap gap-2">{props.children}</View> : null}
    </View>
  );
});

export const IntentPill = memo(function IntentPill(props: {
  readonly intent: SharedContextFlow.Intent;
  readonly name?: string;
  readonly primary?: boolean;
  readonly disabled: boolean;
  readonly onIntent: RunIntent;
}) {
  return (
    <ControlPill
      variant={props.primary ? "primary" : "pill"}
      label={props.intent.label}
      accessibilityLabel={props.name ?? props.intent.label}
      disabled={props.disabled}
      onPress={() => props.onIntent(props.intent)}
    />
  );
});

export const ToggleSwitch = memo(function ToggleSwitch(props: {
  readonly toggle: SharedContextPage.Toggle;
  readonly disabled: boolean;
  readonly onIntent: RunIntent;
}) {
  return (
    <ThemedSwitch
      accessibilityLabel={props.toggle.name}
      disabled={props.disabled}
      value={props.toggle.checked}
      onValueChange={() => props.onIntent(props.toggle.intent)}
    />
  );
});

export const MoreMenu = memo(function MoreMenu(props: {
  readonly name: string;
  readonly actions: ReadonlyArray<SharedContextPage.RowAction>;
  readonly disabled: boolean;
  readonly onIntent: RunIntent;
}) {
  return (
    <Menu
      actions={props.actions.map((action, index) => ({
        id: String(index),
        title: action.intent.label,
        attributes: {
          destructive: SharedContextPage.isDangerous(action.intent),
          disabled: props.disabled,
        },
      }))}
      onPressAction={({ nativeEvent }) => {
        const action = props.actions[Number(nativeEvent.event)];
        if (action !== undefined) props.onIntent(action.intent);
      }}
    >
      <ControlPill icon="ellipsis" accessibilityLabel={props.name} disabled={props.disabled} />
    </Menu>
  );
});

export const PagingRow = memo(function PagingRow(props: {
  readonly paging: SharedContextPage.Paging<unknown>;
  readonly disabled: boolean;
  readonly onFirst: () => void;
  readonly onNext: () => void;
}) {
  const first = props.paging.first;
  return (
    <View className="flex-row flex-wrap gap-2 border-t border-border-subtle px-4 py-3">
      {first === null ? null : (
        <ControlPill
          variant="pill"
          label={first.label}
          accessibilityLabel={first.name}
          disabled={props.disabled}
          onPress={props.onFirst}
        />
      )}
      {props.paging.next === null ? null : (
        <ControlPill
          variant="pill"
          label={props.paging.next.label}
          accessibilityLabel={props.paging.next.name}
          disabled={props.disabled}
          onPress={props.onNext}
        />
      )}
    </View>
  );
});
