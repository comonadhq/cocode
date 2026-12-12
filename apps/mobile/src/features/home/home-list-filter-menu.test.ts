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
    connectionState: "connected",
    connectionError: null,
    connectionErrorTraceId: null,
  } as const;
  const choices = homeListFilterEnvironments(
    [environment, { ...environment, environmentId: older, environmentLabel: "Home" }],
    new Map([[laptop, "laptop"]]),
  );
  expect(choices.map(({ environmentId, icon }) => [environmentId, icon])).toEqual([
    [older, "server.rack"],
    [laptop, "laptopcomputer"],
  ]);
});
