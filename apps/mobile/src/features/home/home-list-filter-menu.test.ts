import { EnvironmentId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";

import { homeListFilterEnvironments } from "./home-list-filter-menu";

vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));

it("[control:sync-ios-icon] keeps each machine icon with its environment when sorting, including older hosts", () => {
  const laptop = EnvironmentId.make("laptop");
  const older = EnvironmentId.make("older");
  const environment = {
    environmentId: laptop,
    environmentLabel: "Work",
    displayUrl: "",
    isRelayManaged: false,
    isEnabled: true,
    isPinned: false,
    connectionState: "connected",
    connectionError: null,
    connectionErrorTraceId: null,
  } as const;
  const choices = (isPinned: boolean) =>
    homeListFilterEnvironments(
      [
        { ...environment, isPinned },
        { ...environment, environmentId: older, environmentLabel: "Home" },
      ],
      new Map([[laptop, "laptop"]]),
    ).map(({ environmentId, icon }) => [environmentId, icon]);
  expect(choices(true)).toEqual([
    [laptop, "laptopcomputer"],
    [older, "server.rack"],
  ]);
  expect(choices(false)).toEqual([
    [older, "server.rack"],
    [laptop, "laptopcomputer"],
  ]);
});
