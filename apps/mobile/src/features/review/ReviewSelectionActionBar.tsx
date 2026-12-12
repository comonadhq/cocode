import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import type { ReviewSelectionActionState } from "./useReviewCommentSelectionController";
import { reviewSelectionBarBottomOffset } from "./reviewCommentSelection";

export function ReviewSelectionActionBar(props: {
  readonly bottomInset: number;
  readonly action: ReviewSelectionActionState | null;
  readonly onClear: () => void;
  readonly onHeightChange?: (height: number) => void;
}) {
  const action = props.action;
  if (!action) {
    return null;
  }

  if (!action.onOpenComment && !action.onQuote) {
    return (
      <View
        pointerEvents="box-none"
        onLayout={(event) => props.onHeightChange?.(Math.ceil(event.nativeEvent.layout.height))}
        style={{
          position: "absolute",
          left: 18,
          right: 18,
          bottom: reviewSelectionBarBottomOffset(props.bottomInset),
          flexDirection: "row",
          justifyContent: "center",
          gap: 10,
        }}
      >
        <View className="h-12 flex-1 flex-row items-center justify-center gap-2 rounded-full bg-primary px-5">
          <SymbolView
            name="line.3.horizontal.decrease.circle"
            size={16}
            tintColorClassName="accent-primary-foreground"
            type="monochrome"
          />
          <Text className="text-base font-cocode-bold text-primary-foreground">{action.title}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear line selection"
          className="h-12 w-12 items-center justify-center rounded-full bg-primary"
          onPress={props.onClear}
        >
          <SymbolView
            name="xmark"
            size={16}
            tintColorClassName="accent-primary-foreground"
            type="monochrome"
          />
        </Pressable>
      </View>
    );
  }

  return (
    <View
      pointerEvents="box-none"
      onLayout={(event) => props.onHeightChange?.(Math.ceil(event.nativeEvent.layout.height))}
      style={{
        position: "absolute",
        left: 16,
        right: 16,
        bottom: reviewSelectionBarBottomOffset(props.bottomInset),
      }}
    >
      <View className="gap-2.5 rounded-[22px] border border-border bg-card p-3">
        <View className="flex-row items-center gap-2 pl-1">
          <View className="min-w-0 flex-1 flex-row items-center gap-2">
            <Text className="font-mono text-xs font-cocode-bold text-foreground" numberOfLines={1}>
              {action.title}
            </Text>
            {action.subtitle ? (
              <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
                {action.subtitle}
              </Text>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear line selection"
            hitSlop={8}
            className="h-7 w-7 items-center justify-center rounded-full bg-subtle-strong"
            onPress={props.onClear}
          >
            <SymbolView
              name="xmark"
              size={12}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
            />
          </Pressable>
        </View>

        <View className="flex-row gap-2">
          {action.onQuote ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Quote selection in composer"
              className="h-11 flex-1 flex-row items-center justify-center gap-2 rounded-full bg-primary px-4"
              onPress={action.onQuote}
            >
              <SymbolView
                name={{ ios: "quote.bubble", android: "chat_bubble" }}
                size={15}
                tintColorClassName="accent-primary-foreground"
                type="monochrome"
              />
              <Text className="text-sm font-cocode-bold text-primary-foreground">Quote</Text>
            </Pressable>
          ) : null}
          {action.onOpenComment ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Comment on selection"
              className="h-11 flex-1 flex-row items-center justify-center gap-2 rounded-full border border-border bg-sheet px-4"
              onPress={action.onOpenComment}
            >
              <SymbolView
                name="text.bubble"
                size={15}
                tintColorClassName="accent-foreground"
                type="monochrome"
              />
              <Text className="text-sm font-cocode-bold text-foreground">Comment</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}
