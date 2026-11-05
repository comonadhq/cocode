import type {
  ArtifactKey,
  ContentDigest,
  ImportGrant,
  ProviderRootId,
  ProviderRootKind,
  SourceUnitManifest,
  UnitRange,
} from "@cocode/contracts/sharedContext";

import { notImplemented } from "./sketchTodo.ts";

export const ARTIFACT_FORMATS = [
  "claude-memory-index",
  "claude-memory-topic",
  "claude-plan",
  "claude-session-jsonl",
  "codex-memory-v1",
  "codex-memory-v2",
  "codex-rollout-jsonl",
  "codex-rollout-zstd",
  "markdown",
] as const;
export type ArtifactFormat = (typeof ARTIFACT_FORMATS)[number];

export type PathClass =
  | { readonly kind: "candidate"; readonly format: ArtifactFormat; readonly parserVersion: string }
  | {
      readonly kind: "excluded";
      readonly reason: "auth-store" | "runtime-config" | "executable-hook" | "provider-internal";
    }
  | { readonly kind: "ignored" };

export const classifyPath = (
  _root: { readonly kind: ProviderRootKind },
  _relativePath: string,
): PathClass => notImplemented("classifyPath");

export interface DiscoveredArtifact {
  readonly artifactKey: ArtifactKey;
  readonly rootId: ProviderRootId;
  readonly relativePath: string;
  readonly format: ArtifactFormat;
  readonly parserVersion: string;
  readonly byteLength: number;
  readonly revision: ContentDigest;
}

export type DiscoveryOutcome =
  | { readonly kind: "artifact"; readonly artifact: DiscoveredArtifact }
  | {
      readonly kind: "excluded";
      readonly relativePath: string;
      readonly reason: Extract<PathClass, { kind: "excluded" }>["reason"] | "outside-root";
    }
  | {
      readonly kind: "unreadable";
      readonly relativePath: string;
      readonly reason: "permission" | "busy" | "changed-during-read" | "too-large";
    }
  | {
      readonly kind: "unsupported";
      readonly relativePath: string;
      readonly reason: "unknown-format" | "no-bounded-decoder" | "malformed";
    };

export type ParsedImportCandidate =
  | {
      readonly kind: "memory";
      readonly entries: ReadonlyArray<{
        readonly range: UnitRange;
        readonly title: string | null;
        readonly providerType: string | null;
        readonly text: string;
      }>;
    }
  | {
      readonly kind: "plan";
      readonly sections: ReadonlyArray<{ readonly range: UnitRange; readonly text: string }>;
    }
  | {
      readonly kind: "project-reference";
      readonly workingDirectory: string | null;
      readonly branch: string | null;
      readonly sessionKey: string;
    }
  | {
      readonly kind: "transcript";
      readonly turns: ReadonlyArray<{
        readonly range: UnitRange;
        readonly role: string;
        readonly text: string;
      }>;
    }
  | {
      readonly kind: "unsupported";
      readonly reason: "malformed" | "unknown-schema" | "invalid-utf8";
    };

export const parseArtifact = (
  _artifact: DiscoveredArtifact,
  _bytes: Uint8Array,
): ParsedImportCandidate => notImplemented("parseArtifact");

export interface PreviewEntry {
  readonly artifact: DiscoveredArtifact;
  readonly parsed: ParsedImportCandidate;
  readonly fingerprint: ContentDigest;
}

export interface ImportUnitPlan {
  readonly artifactKey: ArtifactKey;
  readonly range: UnitRange;
  readonly text: string;
  readonly fingerprint: ContentDigest;
}

export type BindOutcome =
  | { readonly kind: "bound"; readonly units: ReadonlyArray<ImportUnitPlan> }
  | { readonly kind: "new-preview-required"; readonly artifactKeys: ReadonlyArray<ArtifactKey> };

export const bindGrant = (
  _preview: ReadonlyArray<PreviewEntry>,
  _grant: ImportGrant,
): BindOutcome => notImplemented("bindGrant");

export const verifyImportManifest = (
  _grant: ImportGrant,
  _manifest: SourceUnitManifest,
): "matches" | "grant-mismatch" => notImplemented("verifyImportManifest");
