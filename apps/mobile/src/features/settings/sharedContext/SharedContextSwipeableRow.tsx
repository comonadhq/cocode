import * as Haptics from "expo-haptics";
import { useRef, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import ReanimatedSwipeable, {
  SwipeDirection,
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText } from "../../../components/ui/AppText";
import { useSwipeableScrollGateEnabled } from "../../home/thread-swipe-actions";

export interface SharedContextSwipeAction {
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly tone: "accept" | "dismiss";
  readonly onTrigger: () => void;
}

const FAIL_OFFSET_Y: [number, number] = [-10, 10];
const SWIPE_THRESHOLD = 72;
const SWIPE_ACTION_WIDTH = 92;

function SwipeActionPanel(props: {
  readonly action: SharedContextSwipeAction;
  readonly onPress: () => void;
}) {
  const isAccept = props.action.tone === "accept";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.action.accessibilityLabel}
      onPress={props.onPress}
      className={
        isAccept
          ? "h-full items-center justify-center bg-primary px-3"
          : "h-full items-center justify-center bg-danger px-3"
      }
      style={{ width: SWIPE_ACTION_WIDTH }}
    >
      <View className="items-center justify-center gap-1">
        <SymbolView
          name={isAccept ? "checkmark" : "xmark"}
          size={16}
          weight="semibold"
          type="monochrome"
          tintColorClassName={isAccept ? "accent-primary-foreground" : "accent-danger-foreground"}
        />
        <AppText
          textRole="footnote"
          numberOfLines={1}
          className={
            isAccept
              ? "font-cocode-medium text-primary-foreground"
              : "font-cocode-medium text-danger-foreground"
          }
        >
          {props.action.label}
        </AppText>
      </View>
    </Pressable>
  );
}

function ActiveSwipeableRow(props: {
  readonly enabled: boolean;
  readonly rightSwipeAction: SharedContextSwipeAction | null;
  readonly leftSwipeAction: SharedContextSwipeAction | null;
  readonly children: ReactNode;
}) {
  const gateEnabled = useSwipeableScrollGateEnabled();
  const swipeableRef = useRef<SwipeableMethods | null>(null);
  const triggeredRef = useRef(false);
  const { enabled, rightSwipeAction, leftSwipeAction, children } = props;

  const trigger = (action: SharedContextSwipeAction | null) => {
    if (action === null || triggeredRef.current) return;
    triggeredRef.current = true;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    swipeableRef.current?.close();
    action.onTrigger();
  };

  return (
    <ReanimatedSwipeable
      ref={swipeableRef}
      enabled={enabled && gateEnabled}
      failOffsetY={FAIL_OFFSET_Y}
      dragOffsetFromLeft={16}
      dragOffsetFromRight={-16}
      friction={1.2}
      leftThreshold={SWIPE_THRESHOLD}
      rightThreshold={SWIPE_THRESHOLD}
      overshootLeft={false}
      overshootRight={false}
      onSwipeableClose={() => {
        triggeredRef.current = false;
      }}
      onSwipeableOpen={(direction) => {
        if (direction === SwipeDirection.RIGHT) {
          trigger(rightSwipeAction);
        } else {
          trigger(leftSwipeAction);
        }
      }}
      renderLeftActions={
        rightSwipeAction === null
          ? undefined
          : () => (
              <SwipeActionPanel
                action={rightSwipeAction}
                onPress={() => trigger(rightSwipeAction)}
              />
            )
      }
      renderRightActions={
        leftSwipeAction === null
          ? undefined
          : () => (
              <SwipeActionPanel action={leftSwipeAction} onPress={() => trigger(leftSwipeAction)} />
            )
      }
    >
      {children}
    </ReanimatedSwipeable>
  );
}

export function SharedContextSwipeableRow(props: {
  readonly enabled: boolean;
  readonly rightSwipeAction: SharedContextSwipeAction | null;
  readonly leftSwipeAction: SharedContextSwipeAction | null;
  readonly children: ReactNode;
}) {
  if (props.rightSwipeAction === null && props.leftSwipeAction === null) {
    return <>{props.children}</>;
  }
  return (
    <ActiveSwipeableRow
      enabled={props.enabled}
      rightSwipeAction={props.rightSwipeAction}
      leftSwipeAction={props.leftSwipeAction}
    >
      {props.children}
    </ActiveSwipeableRow>
  );
}
