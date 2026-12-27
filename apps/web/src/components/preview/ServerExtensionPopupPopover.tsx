import {
  createExtensionPopupStreamClient,
  createPreviewFramePainter,
  previewStreamModifiers,
  type ExtensionPopupStreamClient,
  type PreviewStreamMouseButton,
  type PreviewStreamViewport,
} from "@cocode/client-runtime/preview/server-browser-stream";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { BrowserExtensionId } from "@cocode/contracts/browserExtension";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup } from "~/components/ui/popover";
import { refreshPreviewStreamAccess, usePreviewStreamAccess } from "~/state/previewStream";

export interface ActiveServerExtensionPopup {
  readonly popupId: string;
  readonly extensionId: BrowserExtensionId;
  readonly extensionName: string;
  readonly width: number;
  readonly height: number;
}

const MAX_UNAUTHORIZED_RETRIES = 2;
const WHEEL_LINE_PX = 16;

const buttonOf = (button: number): PreviewStreamMouseButton =>
  button === 0 ? "left" : button === 1 ? "middle" : button === 2 ? "right" : "none";

export function ServerExtensionPopupPopover(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly tabId: string;
  readonly popup: ActiveServerExtensionPopup | null;
  readonly anchor: HTMLElement | null;
  readonly onClose: () => void;
}) {
  const { environmentId, threadId, tabId, popup, anchor, onClose } = props;
  const gt = useGT();

  return (
    <Popover
      open={popup !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <PopoverPopup
        anchor={anchor}
        align="end"
        side="bottom"
        sideOffset={6}
        padding="none"
        aria-label={popup ? gt`${{ name: popup.extensionName }} popup` : gt`Extension popup`}
      >
        {popup !== null ? (
          <ServerExtensionPopupBody
            key={popup.popupId}
            environmentId={environmentId}
            threadId={threadId}
            tabId={tabId}
            popup={popup}
            onClose={onClose}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}

function ServerExtensionPopupBody(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly tabId: string;
  readonly popup: ActiveServerExtensionPopup;
  readonly onClose: () => void;
}) {
  const { environmentId, threadId, tabId, popup, onClose } = props;
  const gt = useGT();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const clientRef = useRef<ExtensionPopupStreamClient | null>(null);
  const unauthorizedRef = useRef(0);
  const [viewport, setViewport] = useState<PreviewStreamViewport>({
    width: popup.width,
    height: popup.height,
  });
  const [hasFrame, setHasFrame] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const access = usePreviewStreamAccess(environmentId, { retry: !accessDenied });

  const handleClose = useEffectEvent(() => onClose());

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- opens and cleans up the popup WebSocket stream while this popup is mounted
  useEffect(() => {
    const canvas = canvasRef.current;
    if (access === null || accessDenied || canvas === null) return;
    unauthorizedRef.current = 0;

    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const painter = createPreviewFramePainter(canvas, () => {
      setHasFrame(true);
    });
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const client = createExtensionPopupStreamClient(
      {
        access,
        threadId,
        tabId,
        popupId: popup.popupId,
        maxWidth: Math.min(1600, Math.round(800 * ratio)),
        maxHeight: Math.min(1200, Math.round(600 * ratio)),
      },
      {
        onFrame: (jpeg) => {
          unauthorizedRef.current = 0;
          painter.paint(jpeg);
        },
        onViewport: (next) => {
          setViewport(next);
        },
        onConnectedChange: () => {},
        onUnauthorized: () => {
          const attempts = ++unauthorizedRef.current;
          if (attempts >= MAX_UNAUTHORIZED_RETRIES) {
            setAccessDenied(true);
            return;
          }
          refreshTimer = setTimeout(() => refreshPreviewStreamAccess(environmentId), 250);
        },
        onGone: () => handleClose(),
      },
    );
    clientRef.current = client;
    return () => {
      if (refreshTimer !== null) clearTimeout(refreshTimer);
      painter.stop();
      client.stop();
      if (clientRef.current === client) clientRef.current = null;
    };
  }, [access, accessDenied, environmentId, popup.popupId, tabId, threadId]);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- registers a non-passive wheel listener on the popup canvas to prevent panel scrolling
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      const rect = canvas.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return;
      event.preventDefault();
      const x = ((event.clientX - rect.left) / rect.width) * viewport.width;
      const y = ((event.clientY - rect.top) / rect.height) * viewport.height;
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? WHEEL_LINE_PX
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? viewport.height
            : 1;
      clientRef.current?.send({
        type: "wheel",
        x,
        y,
        deltaX: event.deltaX * unit,
        deltaY: event.deltaY * unit,
        modifiers: previewStreamModifiers(event),
      });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [viewport.height, viewport.width]);

  const toPopupPoint = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return null;
    return {
      x: Math.min(
        Math.max(((clientX - rect.left) / rect.width) * viewport.width, 0),
        viewport.width,
      ),
      y: Math.min(
        Math.max(((clientY - rect.top) / rect.height) * viewport.height, 0),
        viewport.height,
      ),
    };
  };

  const handlePointer = (event: PointerEvent<HTMLCanvasElement>) => {
    const point = toPopupPoint(event.clientX, event.clientY);
    if (!point) return;
    if (event.type === "pointerdown") {
      inputRef.current?.focus({ preventScroll: true });
    }
    const action =
      event.type === "pointerdown" ? "down" : event.type === "pointerup" ? "up" : "move";
    const button = action === "move" ? "none" : buttonOf(event.button);
    clientRef.current?.send({
      type: "mouse",
      action,
      x: point.x,
      y: point.y,
      button,
      buttons: event.buttons & 7,
      clickCount: action === "move" ? 0 : event.detail || 1,
      modifiers: previewStreamModifiers(event),
    });
  };

  const handleContextMenu = (event: MouseEvent<HTMLCanvasElement>) => {
    event.preventDefault();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "v") {
      return;
    }
    event.preventDefault();
    const printable =
      event.key.length === 1 && !event.ctrlKey && !event.metaKey ? event.key : undefined;
    clientRef.current?.send({
      type: "key",
      action: "down",
      key: event.key,
      code: event.code,
      keyCode: event.keyCode,
      ...(printable !== undefined ? { text: printable } : {}),
      modifiers: previewStreamModifiers(event),
    });
  };

  const handleKeyUp = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") return;
    event.preventDefault();
    clientRef.current?.send({
      type: "key",
      action: "up",
      key: event.key,
      code: event.code,
      keyCode: event.keyCode,
      modifiers: previewStreamModifiers(event),
    });
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const text = event.clipboardData.getData("text");
    if (text.length === 0) return;
    event.preventDefault();
    clientRef.current?.send({ type: "paste", text });
  };

  const displayWidth = Math.min(Math.max(viewport.width, 240), 800);
  const displayHeight = Math.min(Math.max(viewport.height, 120), 600);

  return (
    <div className="flex flex-col overflow-hidden rounded-[inherit]">
      <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-background/80 px-2.5 py-1.5">
        <span className="truncate text-xs font-medium text-foreground">{popup.extensionName}</span>
        <Button
          variant="ghost"
          size="icon-micro"
          type="button"
          aria-label={gt`Close extension popup`}
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </div>
      <div
        className="relative bg-background"
        style={{
          width: displayWidth,
          height: displayHeight,
          maxWidth: "calc(100vw - 2rem)",
          maxHeight: "calc(100vh - 8rem)",
        }}
      >
        <textarea
          ref={inputRef}
          aria-label={gt`Extension popup keyboard input`}
          className="sr-only"
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
          onPaste={handlePaste}
          readOnly
        />
        <canvas
          ref={canvasRef}
          className="block size-full cursor-default select-none"
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={handlePointer}
          onPointerMove={handlePointer}
          onPointerUp={handlePointer}
          onContextMenu={handleContextMenu}
        />
        {!hasFrame ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/90 px-4 text-center text-xs text-muted-foreground">
            {accessDenied ? (
              <T>This session does not have permission to operate extension popups.</T>
            ) : (
              <T>Opening extension…</T>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
