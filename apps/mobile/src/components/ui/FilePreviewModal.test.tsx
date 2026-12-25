import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { FilePreviewItem, ImagePreviewActions } from "./FilePreviewModal.types";

interface NativeAction {
  readonly identifier: string;
  readonly index: number;
  readonly type: string;
}

async function installNativeViewer(options: { readonly supportsActions: boolean }) {
  vi.resetModules();
  const { requireNativeModule } = await import("expo");
  const listeners = new Set<(event: NativeAction) => void>();
  const calls: { readonly opened: unknown[][]; readonly removed: unknown[][] } = {
    opened: [],
    removed: [],
  };
  Object.assign(requireNativeModule<object>("CoCodeNativeControls"), {
    presentFiles: (...args: unknown[]) => {
      calls.opened.push(args);
      return new Promise<void>(() => {});
    },
    updateFile: async () => {},
    dismissFile: async () => {},
    isFilePreviewFinished: () => false,
    ...(options.supportsActions
      ? {
          removeFile: async (...args: unknown[]) => void calls.removed.push(args),
          addListener: (_event: string, listener: (event: NativeAction) => void) => {
            listeners.add(listener);
            return { remove: () => listeners.delete(listener) };
          },
        }
      : {}),
  });
  return {
    calls,
    listeners,
    press: (index: number, type: string, detail: object = {}) =>
      act(async () => {
        const identifier = String(calls.opened[0]?.[4]);
        for (const listener of listeners) listener({ identifier, index, type, ...detail });
      }),
  };
}

const picture = (name: string) => ({
  kind: "image" as const,
  name,
  uri: `file:///pictures/${name}`,
});
const pictures = [picture("a.png"), picture("b.png"), picture("c.png")] as const;

async function openGallery(
  imageActions?: ImagePreviewActions,
  gallery: readonly FilePreviewItem[] = pictures,
) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const { FilePreviewModal, supportsImagePreviewActions } = await import("./FilePreviewModal");
  const root = createRoot(document.createElement("div"));
  const source = { ...(gallery[1] ?? pictures[1]), gallery };
  const show = (actions: ImagePreviewActions | undefined) =>
    act(async () =>
      root.render(
        <FilePreviewModal source={source} onRequestClose={() => {}} imageActions={actions} />,
      ),
    );
  await show(imageActions);
  return {
    supportsImagePreviewActions,
    show,
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("opens the viewer of an older build with no actions", async () => {
  const viewer = await installNativeViewer({ supportsActions: false });
  await using preview = await openGallery({ onAddToChat: () => {}, onMarkedUp: () => {} });

  expect(preview.supportsImagePreviewActions).toBe(false);
  expect(viewer.calls.opened).toEqual([
    [
      pictures.map(({ uri }) => uri),
      ["a.png", "b.png", "c.png"],
      1,
      pictures.map(({ uri }) => `preview:${uri}`),
      expect.any(String),
    ],
  ]);
});

it("offers only the actions that the caller handles", async () => {
  const viewer = await installNativeViewer({ supportsActions: true });
  await using preview = await openGallery({ onAddToChat: () => {}, onMarkedUp: () => {} });

  expect(preview.supportsImagePreviewActions).toBe(true);
  expect(viewer.calls.opened[0]?.[5]).toEqual({ addToChat: "Add to chat", markUp: "Draw" });
});

it("shows the title and the line under it that each picture brings", async () => {
  const viewer = await installNativeViewer({ supportsActions: true });
  const gallery = pictures.map((item, index) => ({
    ...item,
    viewerTitle: `/page-${index}`,
    viewerSubtitle: `web-check, 14:0${index}`,
  }));
  await using _preview = await openGallery({ onAddToChat: () => {} }, gallery);

  const [, titles, , , , , subtitles] = viewer.calls.opened[0] ?? [];
  expect([titles, subtitles]).toEqual([
    ["/page-0", "/page-1", "/page-2"],
    ["web-check, 14:00", "web-check, 14:01", "web-check, 14:02"],
  ]);
});

it.each([undefined, {}])("opens the viewer of today for a caller with %j", async (actions) => {
  const viewer = await installNativeViewer({ supportsActions: true });
  await using _preview = await openGallery(actions);

  expect(viewer.calls.opened[0]).toHaveLength(5);
});

it("reports the picture of each action and gives the marked copy to the caller", async () => {
  const viewer = await installNativeViewer({ supportsActions: true });
  const reported: unknown[] = [];
  const named = (action: string) => (item: FilePreviewItem) => reported.push([action, item.name]);
  await using _preview = await openGallery({
    onAddToChat: named("add"),
    onOpenThread: named("thread"),
    onMarkedUp: (item, { dispose: _dispose, ...copy }) =>
      reported.push(["marked", item.name, copy]),
  });
  const copy = {
    uri: "file:///tmp/marked.jpeg",
    name: "b.jpeg",
    mimeType: "image/jpeg",
    sizeBytes: 12,
  };

  await viewer.press(2, "add-to-chat");
  await viewer.press(0, "open-thread");
  await viewer.press(1, "marked-up", copy);
  await viewer.press(0, "add-to-chat", { identifier: "another viewer" });

  expect(reported).toEqual([
    ["add", "c.png"],
    ["thread", "a.png"],
    ["marked", "b.png", copy],
  ]);
});

it("gives a drawing to the caller that offered it, also after the connection dropped", async () => {
  const viewer = await installNativeViewer({ supportsActions: true });
  const reported: unknown[] = [];
  await using preview = await openGallery({
    onMarkedUp: (item, copy) => reported.push(["marked", item.name, copy.uri]),
    onDelete: async (item) => {
      reported.push(["delete", item.name]);
      return "kept";
    },
  });
  await preview.show(undefined);
  await viewer.press(1, "marked-up", { uri: "file:///tmp/marked.jpeg" });
  await viewer.press(0, "delete");

  expect(reported).toEqual([
    ["marked", "b.png", "file:///tmp/marked.jpeg"],
    ["delete", "a.png"],
  ]);
});

it("removes a marked copy when its caller is done, or when no caller takes it", async () => {
  using folder = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "marked-copy-"));
  const markedCopy = (name: string) => {
    const path = NodePath.join(folder.path, name);
    NodeFS.writeFileSync(path, "a picture");
    const uri = NodeURL.pathToFileURL(path).href;
    return { uri, name: "b.png", mimeType: "image/png", sizeBytes: 9 };
  };
  const files = () => NodeFS.readdirSync(folder.path);
  const copies: { readonly dispose: () => void }[] = [];
  const taker = await installNativeViewer({ supportsActions: true });
  {
    await using _preview = await openGallery({ onMarkedUp: (_item, copy) => copies.push(copy) });
    await taker.press(1, "marked-up", markedCopy("taken.png"));
    expect(files()).toEqual(["taken.png"]);
    copies[0]?.dispose();
    await vi.dynamicImportSettled();
    expect(files()).toEqual([]);
  }

  const other = await installNativeViewer({ supportsActions: true });
  await using _preview = await openGallery({ onAddToChat: () => {} });
  await other.press(1, "marked-up", markedCopy("unclaimed.png"));
  await vi.dynamicImportSettled();
  expect(files()).toEqual([]);
});

it("stops listening when it closes", async () => {
  const viewer = await installNativeViewer({ supportsActions: true });
  {
    await using _preview = await openGallery();
    expect(viewer.listeners.size).toBe(1);
  }
  expect(viewer.listeners.size).toBe(0);
});

it("drops a page only after its picture is deleted, and asks once", async () => {
  const viewer = await installNativeViewer({ supportsActions: true });
  const refused = Promise.withResolvers<"deleted" | "kept">();
  const deleted = Promise.withResolvers<"deleted" | "kept">();
  const answers = [refused.promise, deleted.promise].values();
  const asked: (string | undefined)[] = [];
  await using _preview = await openGallery({
    onDelete: async (item) => {
      asked.push(item.name);
      return (await answers.next().value) ?? "kept";
    },
  });

  await viewer.press(1, "delete");
  await viewer.press(1, "delete");
  await act(async () => refused.resolve("kept"));
  expect({ asked, removed: viewer.calls.removed }).toEqual({ asked: ["b.png"], removed: [] });

  await viewer.press(1, "delete");
  await act(async () => deleted.resolve("deleted"));
  expect(asked).toEqual(["b.png", "b.png"]);
  expect(viewer.calls.removed).toEqual([[expect.any(String), 1]]);
});

it("keeps the page and asks again when a delete fails", async () => {
  const viewer = await installNativeViewer({ supportsActions: true });
  using warn = vi.spyOn(console, "warn").mockReturnValue();
  const failure = new Error("The server is gone");
  let serverIsGone = true;
  await using _preview = await openGallery({
    onDelete: async () => {
      if (serverIsGone) throw failure;
      return "deleted";
    },
  });

  await viewer.press(1, "delete");
  expect(viewer.calls.removed).toEqual([]);
  expect(warn.mock.calls).toEqual([["[file-preview] could not delete a picture", failure]]);

  serverIsGone = false;
  await viewer.press(1, "delete");
  expect(viewer.calls.removed).toEqual([[expect.any(String), 1]]);
});
