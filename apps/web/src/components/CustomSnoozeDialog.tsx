import { lazy, Suspense, useEffect } from "react";
import { create } from "zustand";
import { randomUUID } from "../lib/utils";
import { DialogWindow } from "./DialogWindow";

const CustomSnoozeForm = lazy(() =>
  import("./CustomSnoozeForm").then((module) => ({ default: module.CustomSnoozeForm })),
);

export type SnoozeChoice = { readonly snoozedUntil: string };
type Request = { readonly key: string; readonly resolve: (choice: SnoozeChoice | null) => void };
const useRequest = create<{ request: Request | null }>(() => ({ request: null }));

export function requestCustomSnooze(): Promise<SnoozeChoice | null> {
  useRequest.getState().request?.resolve(null);
  return new Promise((resolve) => useRequest.setState({ request: { key: randomUUID(), resolve } }));
}

function finishRequest(request: Request | null, choice: SnoozeChoice | null) {
  if (!request || request !== useRequest.getState().request) return;
  useRequest.setState({ request: null });
  request.resolve(choice);
}

export function CustomSnoozeDialogHost() {
  const request = useRequest((state) => state.request);
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- resolves any pending snooze request promise with null when the dialog host unmounts
  useEffect(() => () => finishRequest(useRequest.getState().request, null), []);
  if (!request) return null;
  const finish = (choice: SnoozeChoice | null) => finishRequest(request, choice);
  return (
    <DialogWindow key={request.key} onWindowClosed={() => finish(null)}>
      <Suspense fallback={null}>
        <CustomSnoozeForm finish={finish} />
      </Suspense>
    </DialogWindow>
  );
}
