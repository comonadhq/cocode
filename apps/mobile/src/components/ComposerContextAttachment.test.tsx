import { ComposerContextId, EnvironmentId } from "@cocode/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { childrenOnly, refresh, share, alert } = vi.hoisted(() => ({
  childrenOnly: ({ children }: { children: ReactNode }) => children,
  refresh: vi.fn<() => Promise<string | null>>(),
  share: vi.fn(),
  alert: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios", Version: 26 },
  View: ({ children, ref }: { children: ReactNode; ref?: React.Ref<HTMLDivElement> }) => (
    <div ref={ref}>{children}</div>
  ),
}));
vi.mock("expo-image", () => ({}));
vi.mock("react-native-screens", () => ({ FormSheet: childrenOnly, ScreenStack: childrenOnly }));
vi.mock("uniwind", () => ({ useResolveClassNames: () => ({}) }));
vi.mock("../native/StackHeader", () => ({ nativeHeaderScrollEdgeEffects: () => ({}) }));
vi.mock("../native/sheet-surface", () => ({ formSheetDetents: () => [] }));
vi.mock("../native/ThemedScreenStack", () => ({
  NativeScreen: childrenOnly,
  NativeHeader: ({
    headerRightBarButtonItems,
  }: {
    headerRightBarButtonItems: Array<{ onPress: () => void }>;
  }) => <button id="close" onClick={headerRightBarButtonItems[0]?.onPress} />,
}));
vi.mock("./ui/AppText", () => ({ AppText: "span" }));
vi.mock("./ui/FilePreviewModal", () => ({}));
vi.mock("./ui/NativePresentation", () => ({ PresentationSource: childrenOnly }));
vi.mock("./ui/Dialog", () => ({ alert }));
vi.mock("./ui/Button", () => ({
  Button: ({ onPress }: { onPress: () => void }) => <button id="share" onClick={onPress} />,
}));
vi.mock("../state/assets", () => ({
  useAssetUrlState: () => ({ _tag: "Initial" }),
  useRefreshAssetUrl: () => refresh,
}));
vi.mock("../lib/attachmentDownload", () => ({ downloadAndShareAttachment: share }));
vi.mock("../lib/assetImageSource", () => ({}));
vi.mock("../lib/composerImages", () => ({ composerAttachmentInlineUri: () => undefined }));
vi.mock("../lib/localAttachmentPreview", () => ({ useLocalAttachmentPreview: () => ({}) }));

import { ComposerContextAttachment } from "./ComposerContextAttachment";
import { Sheet } from "./ui/Sheet";

it("[control:sync-fix-50577] stops pending shares when the sheet starts closing or loses its content", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const show = (key: string) =>
    act(() =>
      root.render(
        <Sheet key={key} title="Details" onClose={() => {}}>
          <ComposerContextAttachment
            environmentId={EnvironmentId.make("host")}
            record={{
              version: 1,
              kind: "file",
              contextId: ComposerContextId.make("context"),
              label: "note",
              name: "note.txt",
              attachmentId: "note",
              sizeBytes: 20,
              mimeType: "text/plain",
            }}
          />
        </Sheet>,
      ),
    );
  const click = (id: string) => container.querySelector<HTMLButtonElement>(id)?.click();
  try {
    const pending = Promise.withResolvers<string>();
    refresh.mockReturnValueOnce(pending.promise);
    show("closing");
    act(() => {
      click("#share");
      click("#share");
    });
    expect.soft(refresh).toHaveBeenCalledTimes(1);
    act(() => click("#close"));
    expect(container.querySelector("#share")).not.toBeNull();
    await act(async () => pending.resolve("https://example.test/note"));
    expect.soft(share).not.toHaveBeenCalled();
    const missing = Promise.withResolvers<string | null>();
    refresh.mockReturnValueOnce(missing.promise);
    show("removed");
    act(() => click("#share"));
    show("open");
    await act(async () => missing.resolve(null));
    expect.soft(alert).not.toHaveBeenCalled();
    refresh.mockResolvedValueOnce("https://example.test/note");
    await act(async () => click("#share"));
    expect(share).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
