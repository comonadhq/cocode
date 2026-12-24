import {
  SharedContextPreviewResult,
  SharedContextPreviewTextResult,
} from "@cocode/contracts/sharedContextRpc";
import { describe, expect, it } from "vite-plus/test";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  approveImport,
  checkedText,
  importControl,
  matchingImportGrant,
} from "./sharedContextLocal.ts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { ControlReceipt, ImportGrant } from "@cocode/contracts/sharedContext";

const preview = Schema.decodeSync(SharedContextPreviewResult)({
  kind: "preview",
  previewId: "preview-a",
  rootId: "root-a",
  atRevision: 1,
  entries: [
    {
      accountId: "account-a",
      previewId: "preview-a",
      environmentId: "environment-a",
      bindingId: "binding-a",
      sharedProjectId: "project-a",
      generation: 1,
      artifact: {
        artifactKey: "artifact-a",
        rootId: "root-a",
        relativePath: "memory.md",
        format: "markdown-memory",
        parserVersion: "1",
        byteLength: 8,
        revision: "a".repeat(64),
      },
      fingerprint: "a".repeat(64),
      reviewedMaskedText: "Review A",
      textComplete: true,
      maskedByteLength: 8,
      nextTextOffset: null,
      masking: [],
      sourceKind: "memory",
      ranges: [{ first: 0, last: 0 }],
    },
  ],
  outcomes: [],
  coverage: "complete",
  continuation: null,
  limitations: [],
  omittedEntries: 0,
  omittedOutcomes: 0,
  responseMaxBytes: 131072,
  volume: { visitedEntries: 1, contentFilesRead: 1, contentBytesRead: 8, reviewedBytes: 8 },
});
const decodeText = Schema.decodeSync(SharedContextPreviewTextResult);
const decodeGrant = Schema.decodeSync(ImportGrant);
const decodeReceipt = Schema.decodeSync(ControlReceipt);

describe("immutable import review", () => {
  it("[control:sc-scanreplay-reviewed-text] rejects text from changed bytes or a different preview offset", () => {
    if (preview.kind !== "preview") throw new Error("Preview fixture is unavailable");
    const entry = preview.entries[0];
    if (entry === undefined) throw new Error("Preview fixture entry is missing");
    const text = {
      kind: "text",
      previewId: entry.previewId,
      artifactKey: entry.artifact.artifactKey,
      fingerprint: entry.fingerprint,
      offsetUnit: "masked-utf8-bytes",
      offset: 0,
      nextOffset: null,
      maskedText: "Review A",
      maskedByteLength: 8,
    } satisfies typeof SharedContextPreviewTextResult.Encoded;
    expect(Result.isSuccess(checkedText(entry, decodeText(text), 0))).toBe(true);
    expect(
      Result.isFailure(
        checkedText(
          entry,
          decodeText({ ...text, fingerprint: "b".repeat(64), maskedText: "Review B" }),
          0,
        ),
      ),
    ).toBe(true);
    expect(Result.isFailure(checkedText(entry, decodeText({ ...text, offset: 1 }), 0))).toBe(true);
    expect(
      Result.isFailure(
        checkedText(entry, decodeText({ ...text, nextOffset: 0, maskedText: "" }), 0),
      ),
    ).toBe(true);
    const unicode = { ...entry, maskedByteLength: 5 };
    expect(
      Result.isSuccess(
        checkedText(
          unicode,
          decodeText({ ...text, nextOffset: 4, maskedText: "😀", maskedByteLength: 5 }),
          0,
        ),
      ),
    ).toBe(true);
    expect(
      Result.isFailure(
        checkedText(
          unicode,
          decodeText({ ...text, nextOffset: 2, maskedText: "😀", maskedByteLength: 5 }),
          0,
        ),
      ),
    ).toBe(true);
  });

  it("[control:sc-scanreplay-exact-user-selection] binds account, target, fingerprint and ranges and accepts equivalent grant field order", () => {
    if (preview.kind !== "preview") throw new Error("Preview fixture is unavailable");
    const [entry] = preview.entries;
    if (entry === undefined) throw new Error("Preview fixture entry is missing");
    const input = {
      accountId: entry.accountId,
      environmentId: entry.environmentId,
      sharedProjectId: entry.sharedProjectId,
      rootId: preview.rootId,
      preview,
      selected: [{ artifactKey: entry.artifact.artifactKey, ranges: entry.ranges }],
    };
    const result = importControl(input);
    if (Result.isFailure(result) || result.success._tag !== "authorize-import")
      throw new Error("Valid import selection was rejected");
    expect(result.success.selections).toEqual([
      {
        artifactKey: entry.artifact.artifactKey,
        revision: entry.artifact.revision,
        ranges: entry.ranges,
        fingerprint: entry.fingerprint,
        sourceKind: "memory",
      },
    ]);
    expect(Result.isFailure(importControl({ ...input, accountId: "account-b" }))).toBe(true);
    expect(
      Result.isFailure(
        importControl({
          ...input,
          selected: [{ artifactKey: entry.artifact.artifactKey, ranges: [{ first: 0, last: 1 }] }],
        }),
      ),
    ).toBe(true);
    const grant = decodeGrant({
      importGrantId: "grant-a",
      environmentId: entry.environmentId,
      bindingId: entry.bindingId,
      previewId: preview.previewId,
      rootId: preview.rootId,
      sharedProjectId: entry.sharedProjectId,
      selections: result.success.selections,
      generation: entry.generation,
      state: "authorized",
      grantedBy: entry.accountId,
    });
    const reordered = {
      ...grant,
      selections: grant.selections.map((selection) => ({
        sourceKind: selection.sourceKind,
        fingerprint: selection.fingerprint,
        ranges: selection.ranges,
        revision: selection.revision,
        artifactKey: selection.artifactKey,
      })),
    };
    expect(matchingImportGrant(preview, result.success, [reordered])).toEqual(reordered);
  });
  it("[control:sc-scanreplay-client-receipt] resumes an exact reviewed approval and stops enqueue after an account change", async () => {
    if (preview.kind !== "preview") throw new Error("Preview fixture is unavailable");
    const entry = preview.entries[0];
    if (entry === undefined) throw new Error("Preview fixture entry is missing");
    const input = {
      accountId: entry.accountId,
      environmentId: entry.environmentId,
      sharedProjectId: entry.sharedProjectId,
      rootId: preview.rootId,
      preview,
      selected: [{ artifactKey: entry.artifact.artifactKey, ranges: entry.ranges }],
    };
    const selection = importControl(input);
    if (Result.isFailure(selection) || selection.success._tag !== "authorize-import")
      throw new Error("Selection rejected");
    const grant = decodeGrant({
      importGrantId: "grant-a",
      environmentId: entry.environmentId,
      bindingId: entry.bindingId,
      previewId: preview.previewId,
      rootId: preview.rootId,
      sharedProjectId: entry.sharedProjectId,
      selections: selection.success.selections,
      generation: entry.generation,
      state: "authorized",
      grantedBy: entry.accountId,
    });
    const receipt = decodeReceipt({
      actor: entry.accountId,
      accountRevision: 1,
      outcome: { _tag: "replayed", originalRevision: 1 },
    });
    const calls: unknown[] = [];
    const queued = await approveImport(input, {
      isCurrent: () => true,
      control: async (command) => {
        calls.push(command);
        return AsyncResult.success(receipt);
      },
      query: async (query) => {
        calls.push(query);
        return AsyncResult.success({ _tag: "import-grants", grants: [grant], next: null });
      },
      enqueue: async (request) => {
        calls.push(request);
        return AsyncResult.success({ kind: "queued", units: 1 });
      },
    });
    expect(queued).toEqual({ queued: true, message: "1 item queued for upload." });
    expect(calls).toEqual([
      selection.success,
      {
        _tag: "import-grants",
        environmentId: entry.environmentId,
        previewId: preview.previewId,
        after: null,
        limit: 100,
      },
      { previewId: preview.previewId, importGrantId: grant.importGrantId },
    ]);
    let current = true;
    const staleCalls: string[] = [];
    const stale = await approveImport(input, {
      isCurrent: () => current,
      control: async () => {
        staleCalls.push("control");
        current = false;
        return AsyncResult.success(receipt);
      },
      query: async () => {
        staleCalls.push("query");
        return AsyncResult.success({ _tag: "import-grants", grants: [grant], next: null });
      },
      enqueue: async () => {
        staleCalls.push("enqueue");
        return AsyncResult.success({ kind: "queued", units: 1 });
      },
    });
    expect(stale).toEqual({
      queued: false,
      message: "Your account changed. Open the import preview again.",
    });
    expect(staleCalls).toEqual(["control"]);
    const waiting = await approveImport(input, {
      isCurrent: () => true,
      control: async () => AsyncResult.success(receipt),
      query: async () =>
        AsyncResult.success({ _tag: "import-grants", grants: [grant], next: null }),
      enqueue: async () => AsyncResult.success({ kind: "unavailable", reason: "no-cache" }),
    });
    expect(waiting).toEqual({
      queued: false,
      message:
        "The import was not queued. This environment has not synced with your account yet. Try again after its first sync.",
    });
  });
});
