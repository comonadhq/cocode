import type { ThreadId } from "@cocode/contracts";
import type {
  AccountRevision,
  CoverageGapReason,
  LinkGeneration,
  MaskedRange,
  ProjectLink,
  SharedProjectId,
  SourceClass,
} from "@cocode/contracts/sharedContext";

import { notImplemented } from "./sketchTodo.ts";

export interface DispatchFacts {
  readonly createdBy: "user" | "agent" | "system";
  readonly guest: boolean;
  readonly senderThreadId: ThreadId | null;
  readonly scheduledTrigger: "schedule" | "webhook" | null;
  readonly providerSubagent: boolean;
}

export const classifyDispatch = (_facts: DispatchFacts): SourceClass =>
  notImplemented("classifyDispatch");

export type ToolOutputOrigin =
  | "workspace-command"
  | "workspace-file"
  | "web-fetch"
  | "external-mcp"
  | "shared-context-retrieval"
  | "unknown";

export type TurnSegment =
  | { readonly kind: "dispatch-text"; readonly text: string }
  | { readonly kind: "assistant-text"; readonly text: string }
  | { readonly kind: "tool-call"; readonly tool: string; readonly input: string }
  | {
      readonly kind: "tool-result";
      readonly tool: string;
      readonly output: string;
      readonly origin: ToolOutputOrigin;
    }
  | { readonly kind: "runtime-wrapper"; readonly adapter: string; readonly text: string }
  | { readonly kind: "unavailable"; readonly reason: "truncated-upstream" | "unavailable-source" };

export const classifySegment = (_dispatchClass: SourceClass, _segment: TurnSegment): SourceClass =>
  notImplemented("classifySegment");

export interface CapturePolicyView {
  readonly capturePaused: boolean;
  readonly link: ProjectLink | null;
  readonly observedRevision: AccountRevision;
}

export type CaptureDecision =
  | {
      readonly kind: "capture";
      readonly sharedProjectId: SharedProjectId;
      readonly linkGeneration: LinkGeneration;
      readonly policyRevision: AccountRevision;
    }
  | {
      readonly kind: "gap";
      readonly reason: Extract<CoverageGapReason, "not-captured" | "capture-paused">;
    };

export const decideCapture = (_policy: CapturePolicyView): CaptureDecision =>
  notImplemented("decideCapture");

export const acceptsCapturedUnit = (_input: {
  readonly policyRevision: AccountRevision;
  readonly lastCaptureDisabledAt: AccountRevision | null;
}): boolean => notImplemented("acceptsCapturedUnit");

const maskedTextBrand: unique symbol = Symbol("MaskedText");

/** Text after credential masking. Only `maskCredentials` returns one, so every upload path masks first. */
export interface MaskedText {
  readonly [maskedTextBrand]: true;
  readonly text: string;
  readonly ranges: ReadonlyArray<MaskedRange>;
}

export interface CredentialDetector {
  readonly name: string;
  readonly pattern: RegExp;
}

export interface ExplicitMark {
  readonly start: number;
  readonly end: number;
}

export const maskCredentials = (
  _text: string,
  _input: {
    readonly detectors: ReadonlyArray<CredentialDetector>;
    readonly marks: ReadonlyArray<ExplicitMark>;
  },
): MaskedText => notImplemented("maskCredentials");

export const SOURCE_CHUNK_BYTES = 262_144;

export interface ChunkPlan {
  readonly index: number;
  readonly bytes: Uint8Array;
}

export const planChunks = (_masked: MaskedText): ReadonlyArray<ChunkPlan> =>
  notImplemented("planChunks");
