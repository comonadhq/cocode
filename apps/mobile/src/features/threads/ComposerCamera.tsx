import { useFocusEffect, useIsFocused, useRoute } from "@react-navigation/native";
import { Camera, CameraView, type CameraType } from "expo-camera";
import type { ImagePickerResult } from "expo-image-picker";
import { useGT } from "gt-react-native";
import { use, useCallback, useRef, useState } from "react";
import { Linking, Pressable, StyleSheet, View } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";

import * as Dialog from "../../components/ui/Dialog";
import { FullWindowOverlay } from "react-native-screens";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppForeground } from "../../lib/appState";
import { removeTemporaryCapture } from "../../lib/composerImages";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";

type Capture = {
  resolve: (result: ImagePickerResult | null) => boolean;
  reject: (error: unknown) => void;
};

export function useComposerCamera() {
  const gt = useGT();
  const pending = useRef<Capture | null>(null);
  const [capture, setCapture] = useState<Capture | null>(null);

  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const foreground = useAppForeground();
  const active = useIsFocused() && tabActive && foreground;

  useFocusEffect(
    useCallback(() => {
      if (!active) return;
      return () => {
        pending.current?.resolve(null);
      };
    }, [active]),
  );

  const captureMedia = (_maxVideoBytes?: number) => {
    if (!active || pending.current) return Promise.resolve(null);
    const { promise, resolve, reject } = Promise.withResolvers<ImagePickerResult | null>();
    const request: Capture = {
      resolve(result) {
        if (pending.current !== request) return false;
        pending.current = null;
        setCapture(null);
        resolve(result);
        return true;
      },
      reject(error) {
        if (pending.current !== request) return;
        pending.current = null;
        setCapture(null);
        reject(error);
      },
    };
    pending.current = request;
    const open = async () => {
      let permission = await Camera.getCameraPermissionsAsync();
      if (pending.current !== request) return;
      if (!permission.granted && permission.canAskAgain) {
        permission = await Camera.requestCameraPermissionsAsync();
      }
      if (pending.current !== request) return;
      if (permission.granted) {
        void KeyboardController.dismiss();
        setCapture(request);
        return;
      }
      request.resolve(null);
      if (!permission.canAskAgain) {
        Dialog.alert(
          gt`Camera access needed`,
          gt`Camera access was denied for this app. Open Settings to enable it.`,
          [
            { text: gt`Cancel`, style: "cancel" },
            { text: gt`Open Settings`, onPress: () => void Linking.openSettings() },
          ],
        );
      }
    };
    void open().catch(request.reject);
    return promise;
  };

  return { camera: capture && <ComposerCamera request={capture} />, captureMedia };
}

function ComposerCamera({ request }: { request: Capture }) {
  const gt = useGT();
  const overSheet = useRoute().name === "ThreadReviewComment";
  const camera = useRef<CameraView>(null);
  const insets = useSafeAreaInsets();
  const panelHeight = overSheet ? "55%" : "47%";
  const [facing, setFacing] = useState<CameraType>("back");
  const [phase, setPhase] = useState<"starting" | "ready" | "capturing">("starting");

  const close = () => {
    request.resolve(null);
  };
  const shoot = () => {
    const current = camera.current;
    if (phase !== "ready" || !current) return;
    setPhase("capturing");
    void (async () => {
      const { uri, width, height } = await current.takePictureAsync({ quality: 0.9 });
      const accepted = request.resolve({
        canceled: false,
        assets: [
          { uri, width, height, type: "image", mimeType: "image/jpeg", fileName: "photo.jpg" },
        ],
      });
      if (!accepted) await removeTemporaryCapture(uri);
    })().catch(request.reject);
  };

  return (
    <FullWindowOverlay unstable_accessibilityContainerViewIsModal>
      <View className="flex-1" accessibilityViewIsModal onAccessibilityEscape={close}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Cancel`}
          className="flex-1"
          onPress={close}
        />
        <View
          className="items-center justify-end overflow-hidden rounded-t-[32px] bg-black"
          style={{ height: panelHeight, paddingBottom: Math.max(insets.bottom + 8, 32) }}
        >
          <CameraView
            ref={camera}
            key={facing}
            facing={facing}
            responsiveOrientationWhenOrientationLocked
            style={StyleSheet.absoluteFill}
            onCameraReady={() =>
              setPhase((current) => (current === "starting" ? "ready" : current))
            }
            onMountError={(error) => {
              if (facing === "back" && phase === "starting") {
                setFacing("front");
              } else {
                request.reject(error);
              }
            }}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Take Photo`}
            disabled={phase !== "ready"}
            onPress={shoot}
            className="size-[80px] items-center justify-center rounded-full border-4 border-white bg-black/25 active:opacity-70 disabled:opacity-50"
          >
            <View className="size-[64px] rounded-full bg-white" />
          </Pressable>
        </View>
      </View>
    </FullWindowOverlay>
  );
}
