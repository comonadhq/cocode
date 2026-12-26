import {
  AcpRegistryDriver,
  type AcpRegistryDriverEnv,
} from "@cocode/provider-acp-registry/server/driver";
import { AntigravityDriver, type AntigravityDriverEnv } from "./Drivers/AntigravityDriver.ts";
import { ClaudeDriver, type ClaudeDriverEnv } from "./Drivers/ClaudeDriver.ts";
import { CodexDriver, type CodexDriverEnv } from "./Drivers/CodexDriver.ts";
import { CopilotDriver, type CopilotDriverEnv } from "@cocode/provider-copilot/server";
import { CursorDriver, type CursorDriverEnv } from "@cocode/provider-cursor/server";
import { FxDriver, type FxDriverEnv } from "@cocode/provider-fx/server";
import { GrokDriver, type GrokDriverEnv } from "@cocode/provider-grok/server";
import { OpenCodeDriver, type OpenCodeDriverEnv } from "@cocode/provider-opencode/server/driver";
import { MuseDriver, type MuseDriverEnv } from "@cocode/provider-muse/server/driver";
import { PiDriver, type PiDriverEnv } from "@cocode/provider-pi/server/driver";
import type {
  AnyProviderDriver,
  ProviderUsageReaderEnv,
} from "@cocode/provider-core/server/driver";
import { KiroDriver, type KiroDriverEnv } from "@cocode/provider-kiro/server";

export type BuiltInDriversEnv =
  | AcpRegistryDriverEnv
  | AntigravityDriverEnv
  | ClaudeDriverEnv
  | CodexDriverEnv
  | CopilotDriverEnv
  | CursorDriverEnv
  | FxDriverEnv
  | GrokDriverEnv
  | KiroDriverEnv
  | OpenCodeDriverEnv
  | PiDriverEnv
  | MuseDriverEnv;

export const BUILT_IN_DRIVERS: ReadonlyArray<AnyProviderDriver<BuiltInDriversEnv>> = [
  CodexDriver,
  ClaudeDriver,
  CursorDriver,
  GrokDriver,
  FxDriver,
  OpenCodeDriver,
  CopilotDriver,
  AntigravityDriver,
  KiroDriver,
  PiDriver,
  MuseDriver,
  AcpRegistryDriver,
];

export type BuiltInUsageReadersEnv =
  | ProviderUsageReaderEnv<typeof ClaudeDriver>
  | ProviderUsageReaderEnv<typeof CodexDriver>
  | ProviderUsageReaderEnv<typeof GrokDriver>
  | ProviderUsageReaderEnv<typeof OpenCodeDriver>
  | ProviderUsageReaderEnv<typeof AntigravityDriver>
  | ProviderUsageReaderEnv<typeof CursorDriver>
  | ProviderUsageReaderEnv<typeof PiDriver>
  | ProviderUsageReaderEnv<typeof CopilotDriver>
  | ProviderUsageReaderEnv<typeof MuseDriver>;

/** Order matters: aggregation keeps the first duplicate record. */
export const BUILT_IN_USAGE_DRIVERS: ReadonlyArray<
  AnyProviderDriver<BuiltInDriversEnv, BuiltInUsageReadersEnv>
> = [
  ClaudeDriver,
  CodexDriver,
  GrokDriver,
  PiDriver,
  CopilotDriver,
  OpenCodeDriver,
  MuseDriver,
  AntigravityDriver,
  CursorDriver,
];
