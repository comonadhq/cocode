import {
  ArtifactKey,
  ContentDigest,
  ImportGrant,
  ProviderRootId,
  SourceUnitManifest,
} from "@cocode/contracts/sharedContext";
import { sha256 } from "@noble/hashes/sha2";
import * as Hex from "effect/encoding/Hex";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  bindGrant,
  classifyPath,
  MAX_IMPORT_ARTIFACT_BYTES,
  MAX_IMPORT_RECORD_BYTES,
  parseArtifact,
  verifyImportManifest,
  type ArtifactFormat,
  type DiscoveredArtifact,
  type PreviewEntry,
} from "./importArtifacts.ts";

const decodeArtifactKey = Schema.decodeSync(ArtifactKey);
const decodeRootId = Schema.decodeSync(ProviderRootId);
const decodeDigest = Schema.decodeSync(ContentDigest);
const decodeImportGrant = Schema.decodeSync(ImportGrant);
const decodeManifest = Schema.decodeSync(SourceUnitManifest);
const decodeUntrustedManifest = Schema.decodeUnknownSync(SourceUnitManifest);

const fixtureArtifact = (
  text: string,
  format: ArtifactFormat,
  parserVersion: string,
  sourceKind?: "memory" | "plan" | "transcript" | "project-reference",
) => {
  const bytes = new TextEncoder().encode(text);
  const artifact = {
    artifactKey: decodeArtifactKey("artifact-a"),
    rootId: decodeRootId("root-a"),
    relativePath: "selected.md",
    format,
    parserVersion,
    byteLength: bytes.length,
    revision: decodeDigest(Hex.encode(sha256(bytes))),
    ...(sourceKind === undefined ? {} : { sourceKind }),
  } satisfies DiscoveredArtifact;
  return { artifact, bytes };
};

const fixturePreview = (reviewedText = "alpha\nbeta\n") => {
  const { artifact, bytes } = fixtureArtifact(
    reviewedText,
    "markdown",
    "selected-markdown-v1",
    "memory",
  );
  const grant = decodeImportGrant({
    importGrantId: "grant-a",
    bindingId: "binding-a",
    environmentId: "environment-a",
    previewId: "preview-a",
    rootId: "root-a",
    sharedProjectId: "shared-project",
    selections: [
      {
        artifactKey: "artifact-a",
        revision: artifact.revision,
        fingerprint: artifact.revision,
        ranges: [{ first: 1, last: 1 }],
        sourceKind: "memory",
      },
    ],
    generation: 1,
    state: "authorized",
    grantedBy: "account-a",
  });
  const preview = {
    previewId: grant.previewId,
    environmentId: grant.environmentId,
    bindingId: grant.bindingId,
    accountId: grant.grantedBy,
    sharedProjectId: grant.sharedProjectId,
    generation: grant.generation,
    reviewedText,
    artifact,
    parsed: parseArtifact(artifact, bytes),
    fingerprint: artifact.revision,
  } satisfies PreviewEntry;
  return { preview, grant };
};

describe("shared context artifact import", () => {
  it("[control:sc-scan-fixtures] recognizes native artifact shapes and explicitly selected Markdown roots", () => {
    expect([
      classifyPath({ kind: "claude" }, "projects/project-override/memory/MEMORY.md"),
      classifyPath({ kind: "claude", layout: "memory" }, "project.md"),
      classifyPath({ kind: "claude", layout: "plans" }, "arbitrary-name.md"),
      classifyPath({ kind: "claude" }, "projects/project-override/session-id.jsonl"),
      classifyPath({ kind: "codex" }, "memories/rollout_summaries/one.md"),
      classifyPath({ kind: "codex" }, "memories_v2/memory_summary.md"),
      classifyPath({ kind: "codex" }, "sessions/2026/11/05/rollout-time_thread_rollout.jsonl.zst"),
      classifyPath({ kind: "configured" }, "nested/selected.md"),
      classifyPath({ kind: "codex" }, "plans/not-native.md"),
    ]).toEqual([
      { kind: "candidate", format: "claude-memory-index", parserVersion: "claude-memory-v1" },
      { kind: "candidate", format: "claude-memory-topic", parserVersion: "claude-memory-v1" },
      { kind: "candidate", format: "claude-plan", parserVersion: "claude-plan-v1" },
      { kind: "candidate", format: "claude-session-jsonl", parserVersion: "claude-session-v1" },
      { kind: "candidate", format: "codex-memory-v1", parserVersion: "codex-memory-v1" },
      { kind: "candidate", format: "codex-memory-v2", parserVersion: "codex-memory-v2" },
      { kind: "candidate", format: "codex-rollout-zstd", parserVersion: "codex-rollout-v1" },
      { kind: "candidate", format: "markdown", parserVersion: "selected-markdown-v1" },
      { kind: "ignored" },
    ]);
  });

  it("[control:sc-scanreplay-stable-unit-identity] binds exact reviewed ranges and returns one stable identity across grant retries", () => {
    const { preview, grant } = fixturePreview();
    const bound = bindGrant([preview], grant);
    expect(bound).toEqual({
      kind: "bound",
      units: [
        {
          sourceUnitId: expect.stringMatching(/^import:[0-9a-f]{64}$/),
          artifactKey: "artifact-a",
          range: { first: 1, last: 1 },
          body: expect.objectContaining({ text: "beta\n", ranges: [] }),
          fingerprint: preview.fingerprint,
          revision: preview.artifact.revision,
        },
      ],
    });
    const retried = decodeImportGrant({
      ...grant,
      importGrantId: "grant-retry",
      state: "uploaded",
    });
    expect(bindGrant([preview], retried)).toEqual(bound);
  });

  it("[control:sc-scanreplay-bound-grant] rejects changed bytes and stale preview, root, actor, target, or import generations", () => {
    const { preview, grant } = fixturePreview();
    const other = decodeImportGrant({
      ...grant,
      previewId: "preview-b",
      bindingId: "binding-b",
      environmentId: "environment-b",
      rootId: "root-b",
      sharedProjectId: "other-project",
      generation: 2,
      grantedBy: "account-b",
    });
    const changedEntries: ReadonlyArray<PreviewEntry> = [
      { ...preview, reviewedText: "alpha\nreplacement\n" },
      { ...preview, previewId: other.previewId },
      { ...preview, bindingId: other.bindingId },
      { ...preview, environmentId: other.environmentId },
      { ...preview, accountId: other.grantedBy },
      { ...preview, artifact: { ...preview.artifact, rootId: other.rootId } },
      { ...preview, sharedProjectId: other.sharedProjectId },
      { ...preview, generation: other.generation },
      { ...preview, fingerprint: decodeDigest("0".repeat(64)) },
      { ...preview, parsed: { kind: "memory", entries: [] } },
    ];
    for (const entry of changedEntries) {
      expect(bindGrant([entry], grant)).toEqual({
        kind: "new-preview-required",
        artifactKeys: ["artifact-a"],
      });
    }
    expect(bindGrant([preview], { ...grant, state: "revoked" })).toEqual({
      kind: "new-preview-required",
      artifactKeys: ["artifact-a"],
    });
    expect(bindGrant([], grant)).toEqual({
      kind: "new-preview-required",
      artifactKeys: ["artifact-a"],
    });
  });

  it("[control:sc-scanreplay-range-selection] rejects invalid selected ranges and deduplicates exact repeated selections", () => {
    const { preview, grant } = fixturePreview();
    const selection = grant.selections[0];
    if (selection === undefined) throw new Error("Fixture selection is missing");
    for (const ranges of [
      [{ first: 1, last: 0 }],
      [{ first: 2, last: 2 }],
      [
        { first: 0, last: 1 },
        { first: 1, last: 1 },
      ],
    ]) {
      expect(bindGrant([preview], { ...grant, selections: [{ ...selection, ranges }] })).toEqual({
        kind: "new-preview-required",
        artifactKeys: ["artifact-a"],
      });
    }
    expect(bindGrant([preview], { ...grant, selections: [selection, selection] })).toEqual(
      bindGrant([preview], grant),
    );
    const next = decodeImportGrant({ ...grant, generation: 2 });
    const original = bindGrant([preview], grant);
    const reimported = bindGrant([{ ...preview, generation: next.generation }], next);
    expect(reimported.kind).toBe("bound");
    expect(reimported).not.toEqual(original);
  });

  it("[control:sc-scanreplay-masked-range] masks a selected range as the complete file is masked", () => {
    const label = "PRIVATE KEY";
    const keyLine = "MIIFixtureOnly9+".repeat(4);
    const pictureLine = "Ab9+/x7Z".repeat(8);
    const key = [`-----BEGIN ${label}-----`, ...Array(9).fill(keyLine), `-----END ${label}-----`];
    const file = [
      "Notes",
      ...key,
      "Use pnpm.",
      "iVBORw0KGgo".padEnd(64, "Ab9+/x7Z"),
      pictureLine,
      pictureLine,
      "Done.",
      "",
    ].join("\n");
    const { preview, grant } = fixturePreview(file);
    const selection = grant.selections[0];
    if (selection === undefined) throw new Error("Fixture selection is missing");
    const queued = (first: number, last: number) => {
      const bound = bindGrant([preview], {
        ...grant,
        selections: [{ ...selection, ranges: [{ first, last }] }],
      });
      if (bound.kind !== "bound") throw new Error("Fixture import is not bound");
      return bound.units.map(({ body }) => ({ text: body.text, ranges: body.ranges }));
    };
    const pem = { marker: "detected", detector: "pem-private-key" };
    const keyLength = key.join("\n").length;
    const keyEndLength = key.slice(-3).join("\n").length;
    expect(queued(9, 12)).toEqual([
      {
        text: `${"*".repeat(keyEndLength)}\nUse pnpm.\n`,
        ranges: [{ start: 0, end: keyEndLength, ...pem }],
      },
    ]);
    expect(queued(12, 14)).toEqual([{ text: "Use pnpm.\n[encoded-file-removed]", ranges: [] }]);
    expect(queued(14, 16)).toEqual([{ text: "[encoded-file-removed]\nDone.\n", ranges: [] }]);
    expect(queued(0, 16)).toEqual([
      {
        text: `Notes\n${"*".repeat(keyLength)}\nUse pnpm.\n[encoded-file-removed]\nDone.\n`,
        ranges: [{ start: 6, end: 6 + keyLength, ...pem }],
      },
    ]);
  });

  it("[control:sc-scanreplay-manifest-grant] verifies the exact import grant without treating a masked body digest as its source fingerprint", () => {
    const { preview, grant } = fixturePreview();
    const bound = bindGrant([preview], grant);
    if (bound.kind !== "bound" || bound.units[0] === undefined)
      throw new Error("Fixture import is not bound");
    const maskedDigest = fixtureArtifact("****\n", "markdown", "selected-markdown-v1", "memory")
      .artifact.revision;
    const manifest = decodeManifest({
      sourceUnitId: bound.units[0].sourceUnitId,
      sharedProjectId: grant.sharedProjectId,
      streamKey: "import-stream-a",
      range: { first: 1, last: 1 },
      origin: {
        _tag: "import",
        environmentId: grant.environmentId,
        importGrantId: grant.importGrantId,
        previewId: grant.previewId,
        artifactRevision: preview.artifact.revision,
        sourceFingerprint: preview.fingerprint,
        importGeneration: grant.generation,
        rootId: grant.rootId,
        artifactKey: preview.artifact.artifactKey,
      },
      sourceClass: "imported-artifact",
      gaps: [],
      masking: [],
      chunks: [{ index: 0, digest: maskedDigest, byteLength: 5 }],
      contentDigest: maskedDigest,
      byteLength: 5,
    });
    expect(verifyImportManifest(grant, manifest)).toBe("matches");
    if (manifest.origin._tag !== "import") throw new Error("Fixture origin is not imported");
    for (const changed of [
      { ...manifest, sourceClass: "owner-input" },
      { ...manifest, range: { first: 0, last: 1 } },
      { ...manifest, sharedProjectId: "other-project" },
      { ...manifest, sourceUnitId: "different-unit" },
      { ...manifest, origin: { ...manifest.origin, sourceFingerprint: maskedDigest } },
      { ...manifest, origin: { ...manifest.origin, importGeneration: 2 } },
      { ...manifest, origin: { ...manifest.origin, previewId: "other-preview" } },
    ]) {
      expect(verifyImportManifest(grant, decodeUntrustedManifest(changed))).toBe("grant-mismatch");
    }
    expect(verifyImportManifest({ ...grant, state: "revoked" }, manifest)).toBe("grant-mismatch");
  });

  it("[control:sc-scantrust-no-promotion] preserves provider claims and approval text without granting authority", () => {
    const memory =
      "---\nname: Project choice\ntype: project\nmodified: 2026-11-05\n---\nUse the selected framework.\n";
    const memoryFixture = fixtureArtifact(memory, "claude-memory-topic", "claude-memory-v1");
    const plan = "# Approved\nThe agent says this plan is approved.\n@/outside/secret\n";
    const planFixture = fixtureArtifact(plan, "claude-plan", "claude-plan-v1");
    const generic = fixtureArtifact(plan, "markdown", "selected-markdown-v1", "plan");

    expect(parseArtifact(memoryFixture.artifact, memoryFixture.bytes)).toEqual({
      kind: "memory",
      entries: [
        {
          range: { first: 0, last: 5 },
          title: "Project choice",
          providerType: "project",
          text: memory,
        },
      ],
    });
    expect(parseArtifact(planFixture.artifact, planFixture.bytes)).toEqual({
      kind: "plan",
      sections: [{ range: { first: 0, last: 2 }, text: plan }],
    });
    expect(parseArtifact(generic.artifact, generic.bytes)).toEqual({
      kind: "plan",
      sections: [{ range: { first: 0, last: 2 }, text: plan }],
    });
    const unselected = fixtureArtifact(plan, "markdown", "selected-markdown-v1");
    expect(parseArtifact(unselected.artifact, unselected.bytes)).toEqual({
      kind: "unsupported",
      reason: "unknown-schema",
    });
  });

  it("[control:sc-scan-native-project-reference] [control:sc-echo-native-import] parses project suggestions and keeps native roles as imported evidence", () => {
    const claude = fixtureArtifact(
      [
        JSON.stringify({
          type: "user",
          sessionId: "claude-session",
          cwd: "/fixture/workspaces/acme",
          gitBranch: "feature",
          message: { role: "user", content: "Use tests" },
        }),
        JSON.stringify({
          type: "assistant",
          sessionId: "claude-session",
          message: { role: "assistant", content: [{ type: "text", text: "I will" }] },
        }),
      ].join("\n"),
      "claude-session-jsonl",
      "claude-session-v1",
    );
    const codex = fixtureArtifact(
      [
        JSON.stringify({
          type: "session_meta",
          payload: {
            id: "codex-session",
            cwd: "/fixture/workspaces/acme",
            cli_version: "0.166.0",
            git: { branch: "feature" },
          },
        }),
        JSON.stringify({
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "Use tests" }],
          },
        }),
      ].join("\n"),
      "codex-rollout-jsonl",
      "codex-rollout-v1",
    );

    expect(parseArtifact(claude.artifact, claude.bytes)).toEqual({
      kind: "project-reference",
      workingDirectory: "/fixture/workspaces/acme",
      branch: "feature",
      sessionKey: "claude-session",
    });
    expect(parseArtifact(codex.artifact, codex.bytes)).toEqual({
      kind: "project-reference",
      workingDirectory: "/fixture/workspaces/acme",
      branch: "feature",
      sessionKey: "codex-session",
    });
    expect(parseArtifact({ ...claude.artifact, sourceKind: "transcript" }, claude.bytes)).toEqual({
      kind: "transcript",
      turns: [
        {
          range: { first: 0, last: 0 },
          role: "user",
          text: "Use tests",
          sourceClass: "imported-artifact",
        },
        {
          range: { first: 1, last: 1 },
          role: "assistant",
          text: "I will",
          sourceClass: "imported-artifact",
        },
      ],
    });
    expect(parseArtifact({ ...codex.artifact, sourceKind: "transcript" }, codex.bytes)).toEqual({
      kind: "transcript",
      turns: [
        {
          range: { first: 1, last: 1 },
          role: "user",
          text: "Use tests",
          sourceClass: "imported-artifact",
        },
      ],
    });
  });

  it("[control:sc-scan-format-rejections] reports unsupported compression, schema changes, and changed revisions explicitly", () => {
    const fixture = fixtureArtifact("# Memory\n", "codex-memory-v2", "codex-memory-v2");
    expect(
      parseArtifact(
        { ...fixture.artifact, format: "codex-rollout-zstd", parserVersion: "codex-rollout-v1" },
        fixture.bytes,
      ),
    ).toEqual({
      kind: "unsupported",
      reason: "no-bounded-decoder",
    });
    expect(
      parseArtifact({ ...fixture.artifact, parserVersion: "unknown-version" }, fixture.bytes),
    ).toEqual({
      kind: "unsupported",
      reason: "unknown-schema",
    });
    expect(parseArtifact(fixture.artifact, new TextEncoder().encode("# Changed\n"))).toEqual({
      kind: "unsupported",
      reason: "revision-mismatch",
    });
    const malformed = fixtureArtifact('{"type":', "claude-session-jsonl", "claude-session-v1");
    expect(parseArtifact(malformed.artifact, malformed.bytes)).toEqual({
      kind: "unsupported",
      reason: "malformed",
    });
    const invalidBytes = new Uint8Array([0xc3, 0x28]);
    expect(
      parseArtifact(
        {
          ...fixture.artifact,
          byteLength: invalidBytes.length,
          revision: decodeDigest(Hex.encode(sha256(invalidBytes))),
        },
        invalidBytes,
      ),
    ).toEqual({ kind: "unsupported", reason: "invalid-utf8" });
  });

  it("[control:sc-scan-codex-memory-layouts] reads both Codex memory stores without guessing a summary version", () => {
    const text = "v1\n## User profile\nA provider-derived preference.\n";
    for (const format of ["codex-memory-v1", "codex-memory-v2"] as const) {
      const fixture = fixtureArtifact(text, format, format);
      expect(
        parseArtifact(
          {
            ...fixture.artifact,
            relativePath: `${format === "codex-memory-v1" ? "memories" : "memories_v2"}/memory_summary.md`,
          },
          fixture.bytes,
        ),
      ).toEqual({
        kind: "memory",
        entries: [{ range: { first: 0, last: 2 }, title: null, providerType: null, text }],
      });
    }
    const changed = fixtureArtifact(
      "v2\nUnknown summary schema\n",
      "codex-memory-v2",
      "codex-memory-v2",
    );
    expect(
      parseArtifact(
        { ...changed.artifact, relativePath: "memories_v2/memory_summary.md" },
        changed.bytes,
      ),
    ).toEqual({
      kind: "unsupported",
      reason: "unknown-schema",
    });
  });

  it("[control:sc-scan-native-history-rejections] refuses unsupported fork and rollback histories instead of presenting them as complete", () => {
    for (const records of [
      [
        {
          type: "session_meta",
          payload: { id: "fork", cwd: "/fixture/workspaces/acme", forked_from_id: "parent" },
        },
      ],
      [
        { type: "session_meta", payload: { id: "session", cwd: "/fixture/workspaces/acme" } },
        { type: "event_msg", payload: { type: "thread_rolled_back", num_turns: 1 } },
      ],
      [
        { type: "session_meta", payload: { id: "session-a" } },
        { type: "session_meta", payload: { id: "session-b" } },
      ],
    ]) {
      const fixture = fixtureArtifact(
        records.map((record) => JSON.stringify(record)).join("\n"),
        "codex-rollout-jsonl",
        "codex-rollout-v1",
        "transcript",
      );
      expect(parseArtifact(fixture.artifact, fixture.bytes)).toEqual({
        kind: "unsupported",
        reason: "unsupported-history",
      });
    }
  });

  it("[control:sc-scanroot-parser-allocation-bounds] bounds artifact and JSON record allocation with an exact-limit positive control", () => {
    const text = "a".repeat(MAX_IMPORT_ARTIFACT_BYTES);
    const limit = fixtureArtifact(text, "markdown", "selected-markdown-v1", "memory");
    expect(parseArtifact(limit.artifact, limit.bytes)).toEqual({
      kind: "memory",
      entries: [{ range: { first: 0, last: 0 }, title: null, providerType: null, text }],
    });
    const excess = fixtureArtifact(text + "a", "markdown", "selected-markdown-v1", "memory");
    expect(parseArtifact(excess.artifact, excess.bytes).kind).toBe("unsupported");
    expect(parseArtifact(excess.artifact, excess.bytes)).toEqual({
      kind: "unsupported",
      reason: "too-large",
    });
    const record = fixtureArtifact(
      JSON.stringify({
        type: "user",
        sessionId: "session",
        message: { role: "user", content: "a".repeat(MAX_IMPORT_RECORD_BYTES) },
      }),
      "claude-session-jsonl",
      "claude-session-v1",
    );
    expect(parseArtifact(record.artifact, record.bytes)).toEqual({
      kind: "unsupported",
      reason: "too-large",
    });
  });

  it("[control:sc-scanroot-excluded-paths] excludes authentication, runtime configuration, hooks, and path escapes before classification", () => {
    expect([
      classifyPath({ kind: "codex" }, "auth.json"),
      classifyPath({ kind: "configured" }, "nested/.claude.json"),
      classifyPath({ kind: "configured" }, "settings.json"),
      classifyPath({ kind: "configured" }, "CLAUDE.md"),
      classifyPath({ kind: "configured" }, "hooks/post-import.md"),
      classifyPath({ kind: "configured" }, "nested/.git/notes.md"),
      classifyPath({ kind: "configured" }, "../outside.md"),
      classifyPath({ kind: "configured" }, "C:\\outside.md"),
      classifyPath({ kind: "configured" }, "/outside.md"),
      classifyPath({ kind: "configured" }, "memory/../../outside.md"),
    ]).toEqual([
      { kind: "excluded", reason: "auth-store" },
      { kind: "excluded", reason: "auth-store" },
      { kind: "excluded", reason: "runtime-config" },
      { kind: "excluded", reason: "runtime-config" },
      { kind: "excluded", reason: "executable-hook" },
      { kind: "excluded", reason: "provider-internal" },
      { kind: "excluded", reason: "outside-root" },
      { kind: "excluded", reason: "outside-root" },
      { kind: "excluded", reason: "outside-root" },
      { kind: "excluded", reason: "outside-root" },
    ]);
    expect(classifyPath({ kind: "configured" }, "notes/allowed.md")).toEqual({
      kind: "candidate",
      format: "markdown",
      parserVersion: "selected-markdown-v1",
    });
  });
});
