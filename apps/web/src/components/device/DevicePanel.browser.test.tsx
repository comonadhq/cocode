import { requirePresent } from "@cocode/shared/testing/requirePresent";
import {
  EnvironmentId,
  ThreadId,
  type DeviceServiceState,
  type ScopedThreadRef,
} from "@cocode/contracts";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  selectThreadRightPanelState,
  useRightPanelStore,
  type RightPanelSurface,
} from "~/rightPanelStore";
import {
  applyDeviceSnapshot,
  resetDeviceSessionBaselinesForTests,
} from "../preview/agentOpenedPreviews";

import { act, render } from "../../../test/render";

import { DevicePanel } from "./DevicePanel";
import "~/index.css";

type CommandResult =
  | { _tag: "Success"; value: Pick<DeviceServiceState["sessions"][number], "hostId" | "deviceId"> }
  | { _tag: "Failure"; cause: unknown };
const mocks = vi.hoisted(() => ({
  open: vi.fn<(request: unknown) => Promise<CommandResult>>(),
  close: vi.fn<(request: unknown) => Promise<CommandResult>>(),
  list: vi.fn<(request: unknown) => Promise<CommandResult>>(),
  shutdown: vi.fn<(request: unknown) => Promise<CommandResult>>(),
}));
const phone = {
  hostId: "local",
  id: "phone",
  name: "Phone",
  platform: "ios",
  version: "iOS 19",
  booted: false,
  physical: false,
} as const;
const deviceState: DeviceServiceState = {
  hosts: [
    {
      id: "local",
      kind: "local",
      label: "This Mac",
      platforms: [{ platform: "ios", available: true }],
      hubInstalled: true,
      agentDeviceInstalled: true,
    },
  ],
  hostStatus: "ready",
  hostStatuses: { local: { status: "ready" } },
  devices: [phone],
  sessions: [
    {
      threadId: ThreadId.make("thread-1"),
      hostId: "local",
      deviceId: "phone",
      platform: "ios",
      openedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
  onboardingCompleted: true,
  agentAccessEnabled: true,
  hubBasePath: "/api/device-hub",
  revision: 1,
};
let currentState = deviceState;
// One probe per environment, however many views mount it; each probe sends one list.
vi.mock("~/state/device", async () => {
  const Effect = await import("effect/Effect");
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    deviceEnvironment: { list: "list", open: "open", close: "close", shutdown: "shutdown" },
    deviceHostProbeAtom: Atom.family((environmentId: string) =>
      Atom.make(() => Effect.promise(() => mocks.list({ environmentId, input: {} }))),
    ),
    NO_DEVICE_PROBE_ATOM: Atom.make(AsyncResult.initial<void, never>()),
    useDeviceState: () => ({ state: currentState, loaded: true }),
  };
});
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: string) =>
    command === "open"
      ? mocks.open
      : command === "close"
        ? mocks.close
        : command === "list"
          ? mocks.list
          : command === "shutdown"
            ? mocks.shutdown
            : () => Promise.resolve({ _tag: "Success", value: {} }),
}));
vi.mock("~/state/query", () => ({ formatEnvironmentQueryError: () => "Device failed" }));
vi.mock("~/components/device/DeviceHostUpdates", () => ({ DeviceHostUpdates: () => null }));
vi.mock("~/components/device/DeviceWorkspace", () => ({
  DeviceWorkspace: ({ onPowerOff }: { onPowerOff: () => void }) => (
    <button onClick={onPowerOff}>Power off</button>
  ),
}));
vi.mock("~/components/preview/PreviewPanelShell", () => ({
  PreviewPanelShell: ({ children }: { children: ReactNode }) => (
    <div className="flex h-full min-h-0 flex-col">{children}</div>
  ),
}));

const threadA = {
  environmentId: EnvironmentId.make("environment-a"),
  threadId: ThreadId.make("thread-1"),
};
// The panel stays mounted across both kinds of switch.
const switches = [
  ["another thread", { environmentId: threadA.environmentId, threadId: ThreadId.make("thread-2") }],
  [
    "the same thread id in another environment",
    { ...threadA, environmentId: EnvironmentId.make("environment-b") },
  ],
] as const;
const threadB = switches[0][1];
const picker: Extract<RightPanelSurface, { kind: "device" }> = { id: "device", kind: "device" };
const phoneTarget = { hostId: "local", deviceId: "phone", platform: "ios", name: "Phone" };
const opened = { _tag: "Success", value: requirePresent(deviceState.sessions[0]) } as const;
const failed = { _tag: "Failure", cause: new Error("boom") } as const;

const deferred = () => {
  let settle!: (result: CommandResult) => void;
  const promise = new Promise<CommandResult>((resolve) => (settle = resolve));
  return { promise, settle };
};

let container: HTMLDivElement;
// Fixed key and a changing threadRef, as RightPanelSurfaceContent mounts it.
const devicePanel = (threadRef: ScopedThreadRef, surface = picker) => (
  <DevicePanel
    key="device-panel"
    mode="embedded"
    threadRef={threadRef}
    surface={surface}
    visible
    onDismissSetup={() => undefined}
  />
);
const startButton = () => container.querySelector<HTMLButtonElement>('[aria-label="Start Phone"]');
const click = (button: HTMLButtonElement | null) =>
  act(async () => {
    button!.click();
  });
const errors = () => container.querySelectorAll('[role="alert"]');

function setup() {
  vi.resetAllMocks();
  resetDeviceSessionBaselinesForTests();
  useRightPanelStore.setState({ byThreadKey: {} });
  useRightPanelStore.getState().open(threadA, "device");
  useRightPanelStore.getState().open(threadB, "device");
  mocks.list.mockResolvedValue({ _tag: "Success", value: { hostId: "local", deviceId: "" } });
  currentState = deviceState;
  container = document.createElement("div");
  container.style.width = "480px";
  container.style.height = "800px";
}

const surfaces = (ref: ScopedThreadRef) =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces;
const startedPhone = { id: "device:local:phone", kind: "device", target: phoneTarget };

describe("DevicePanel thread switches", () => {
  it.each(["before", "after"])(
    "[control:sync-fix-51774] keeps a closed picker closed when the session appears %s the reply",
    async (order) => {
      setup();
      const options = { sheetLayout: false, autoShowFloatingPreview: false };
      const snapshot = (state: DeviceServiceState) =>
        applyDeviceSnapshot(threadA.environmentId, state, options);
      currentState = { ...deviceState, sessions: [] };
      snapshot(currentState);
      const pending = deferred();
      mocks.open.mockReturnValueOnce(pending.promise);
      await using screen = await render(devicePanel(threadA), { container });
      await click(startButton());
      expect(mocks.open).toHaveBeenCalledOnce();
      useRightPanelStore.getState().closeSurface(threadA, picker.id);
      await screen.unmount();
      const session = { ...opened.value, deviceId: "booted-phone" };
      const booted = {
        ...deviceState,
        devices: [{ ...phone, id: session.deviceId, booted: true }],
        sessions: [session],
      };
      if (order === "before") snapshot(booted);
      expect(surfaces(threadA)).toEqual([]);
      useRightPanelStore.getState().open(threadA, "device");
      await act(async () => pending.settle({ ...opened, value: session }));
      snapshot({ ...booted, devices: [] });
      snapshot(booted);
      expect(surfaces(threadA)).toEqual([picker]);
      snapshot(currentState);
      snapshot(deviceState);
      expect(surfaces(threadA)).toEqual([startedPhone]);
    },
  );

  it("reveals only the live agent session after a picker fails on the same host", async () => {
    setup();
    const snapshot = (state: DeviceServiceState) =>
      applyDeviceSnapshot(threadA.environmentId, state, {
        sheetLayout: false,
        autoShowFloatingPreview: false,
      });
    currentState = { ...deviceState, sessions: [] };
    snapshot(currentState);
    const pending = deferred();
    mocks.open.mockReturnValueOnce(pending.promise);
    await using _screen = await render(devicePanel(threadA), { container });
    await click(startButton());
    const other = { ...opened.value, deviceId: "tablet" };
    snapshot({
      ...deviceState,
      devices: [phone, { ...phone, id: other.deviceId }],
      sessions: [other, opened.value],
    });
    snapshot(deviceState);
    await act(async () => pending.settle(failed));
    expect(surfaces(threadA)).toEqual([startedPhone]);
  });

  it("keeps the latest pick pending across switches away and back", async () => {
    setup();
    const first = deferred();
    const second = deferred();
    const latest = deferred();
    mocks.open
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(latest.promise);
    await using screen = await render(devicePanel(threadA), { container });
    await click(startButton());
    await screen.rerender(devicePanel(threadB));
    await click(startButton());
    await screen.rerender(devicePanel(threadA));
    await click(startButton());

    await act(async () => first.settle(failed));

    expect(startButton()).toBeNull();
    expect(errors()).toHaveLength(0);
    expect([surfaces(threadA), surfaces(threadB)]).toEqual([[picker], [picker]]);

    const otherSession = { ...opened.value, threadId: threadB.threadId };
    await act(async () => second.settle({ ...opened, value: otherSession }));

    expect(startButton()).toBeNull();
    expect([surfaces(threadA), surfaces(threadB)]).toEqual([[picker], [startedPhone]]);

    await act(async () => latest.settle(opened));

    expect(startButton()?.disabled).toBe(false);
    expect(errors()).toHaveLength(0);
    expect([surfaces(threadA), surfaces(threadB)]).toEqual([[startedPhone], [startedPhone]]);
  });
});

describe("DevicePanel stopping devices", () => {
  const tablet = { ...phone, id: "tablet", name: "Tablet", booted: true } as const;
  const usbPhone = {
    ...phone,
    id: "usb",
    name: "USB Phone",
    booted: true,
    physical: true,
  } as const;
  const shutdownOf = (device: { readonly id: string }) => [
    {
      environmentId: threadA.environmentId,
      input: { hostId: "local", deviceId: device.id, platform: "ios" },
    },
  ];

  it("stops one running device, and stop all stops every running simulator", async () => {
    setup();
    const runningPhone = { ...phone, booted: true };
    currentState = { ...deviceState, devices: [runningPhone, tablet, usbPhone] };
    mocks.shutdown.mockResolvedValue(opened);
    await using screen = await render(devicePanel(threadA), { container });

    await expect
      .element(screen.getByRole("button", { name: "Stop USB Phone" }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Stop Tablet" }).click();
    await vi.waitFor(() => expect(mocks.shutdown.mock.calls).toEqual([shutdownOf(tablet)]));

    mocks.shutdown.mockClear();
    await screen.getByRole("button", { name: "Stop all devices" }).click();
    await vi.waitFor(() =>
      expect(mocks.shutdown.mock.calls).toEqual([shutdownOf(runningPhone), shutdownOf(tablet)]),
    );
  });
});
