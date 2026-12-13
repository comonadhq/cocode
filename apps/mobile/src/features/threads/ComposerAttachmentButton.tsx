import type { MenuAction } from "@react-native-menu/menu";
import type { ReactNode } from "react";
import { Platform, Pressable } from "react-native";

import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import type { ComposerMediaSource } from "../../lib/composerImages";
import { useComposerCamera } from "./ComposerCamera";

const MEDIA_MENU_ACTIONS: MenuAction[] = [
  ...(Platform.OS === "ios" ? [{ id: "camera", title: "Take Photo", image: "camera" }] : []),
  { id: "photos", title: "Photo Library", image: "photo" },
];
const FILES_MENU_ACTION: MenuAction = { id: "files", title: "Choose Files", image: "folder" };

export function ComposerAttachmentButton(props: {
  readonly disabled?: boolean;
  readonly size?: "regular" | "large";
  readonly supportsFiles?: boolean;
  readonly children?: ReactNode;
  readonly onPickMedia: (source: ComposerMediaSource) => Promise<void>;
  readonly onPickFiles?: () => Promise<void>;
}) {
  const { scale } = useAndroidControlSizing();
  const { camera, takePhoto } = useComposerCamera();
  const label = props.children ? "Add image" : "Add attachment";
  const button = props.children ?? (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      className="size-[44px] shrink-0 items-center justify-center rounded-full active:opacity-70 disabled:opacity-50"
      onPress={
        Platform.OS !== "ios" && !props.supportsFiles
          ? () => void props.onPickMedia("library")
          : undefined
      }
      disabled={props.disabled}
    >
      <SymbolView
        name="plus"
        size={Math.round((props.size === "large" ? 26 : 20) * scale)}
        weight="regular"
        tintColorClassName="accent-icon"
        type="monochrome"
      />
    </Pressable>
  );

  const actions =
    props.supportsFiles && props.onPickFiles
      ? [...MEDIA_MENU_ACTIONS, FILES_MENU_ACTION]
      : MEDIA_MENU_ACTIONS;

  if (Platform.OS !== "ios" && !props.supportsFiles) return button;
  return (
    <>
      {camera}
      {props.disabled ? (
        button
      ) : (
        <Menu
          accessible
          accessibilityLabel={label}
          accessibilityRole="button"
          actions={actions}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "camera") {
              void props.onPickMedia({ takePhoto });
            } else if (nativeEvent.event === "photos") {
              void props.onPickMedia("library");
            } else if (nativeEvent.event === "files") {
              void props.onPickFiles?.();
            }
          }}
        >
          {button}
        </Menu>
      )}
    </>
  );
}
