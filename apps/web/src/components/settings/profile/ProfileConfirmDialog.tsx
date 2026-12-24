import type { ConfirmText } from "@cocode/client-runtime/relay";
import { T } from "gt-react";
import { useRef } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";

interface DialogOrigin {
  readonly button: HTMLElement;
  readonly section: HTMLElement | null;
}

export function useDialogOrigin() {
  const origin = useRef<DialogOrigin | null>(null);
  return {
    remember: (button: HTMLElement) => {
      origin.current = { button, section: button.closest("section") };
    },
    returnFocus: () => {
      const { current } = origin;
      return current?.button.isConnected ? current.button : (current?.section ?? null);
    },
  };
}

export function ProfileConfirmDialog({
  text,
  busy = false,
  returnFocus,
  onConfirm,
  onCancel,
}: {
  readonly text: ConfirmText | null;
  readonly busy?: boolean;
  readonly returnFocus: () => HTMLElement | null;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <AlertDialog
      open={text !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
    >
      <AlertDialogPopup finalFocus={returnFocus}>
        {text === null ? null : (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>{text.title}</AlertDialogTitle>
              <AlertDialogDescription render={<div className="space-y-2" />}>
                {text.body.map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose
                disabled={busy}
                render={<Button variant="outline" disabled={busy} />}
              >
                <T>Cancel</T>
              </AlertDialogClose>
              <Button variant="destructive" disabled={busy} onClick={onConfirm}>
                {busy ? <Spinner size="sm" /> : null}
                {text.confirm}
              </Button>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogPopup>
    </AlertDialog>
  );
}
