import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  AccountId,
  BindingId,
  ImportGeneration,
  ImportGrant,
  ImportPreviewId,
  ProviderRootGrant,
  SharedProjectId,
} from "@cocode/contracts/sharedContext";
import { bindGrant } from "@cocode/shared/sharedContext/importArtifacts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProviderArtifactScanner from "./ProviderArtifactScanner.ts";
import {
  CLAUDE_FIXTURE,
  CODEX_FIXTURE,
  MARKDOWN_FIXTURE,
} from "./ProviderArtifactScanner.fixtures.ts";

const decodeAccountId = Schema.decodeSync(AccountId);
const decodeBindingId = Schema.decodeSync(BindingId);
const decodeEnvironmentId = Schema.decodeSync(EnvironmentId);
const decodeRoot = Schema.decodeSync(ProviderRootGrant);
const decodePreviewId = Schema.decodeSync(ImportPreviewId);
const decodeProjectId = Schema.decodeSync(SharedProjectId);
const decodeGeneration = Schema.decodeSync(ImportGeneration);
const decodeImportGrant = Schema.decodeSync(ImportGrant);

const binding = {
  accountId: decodeAccountId("account-a"),
  bindingId: decodeBindingId("binding-a"),
  environmentId: decodeEnvironmentId("environment-a"),
};

const writeFixture = Effect.fn("ProviderArtifactScanner.test.writeFixture")(function* (
  root: string,
  files: ReadonlyArray<{ readonly relativePath: string; readonly text: string }>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const file of files) {
    const filePath = path.join(root, file.relativePath);
    yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fs.writeFileString(filePath, file.text);
  }
});

const previewRoot = Effect.fn("ProviderArtifactScanner.test.previewRoot")(function* (
  root: ProviderRootGrant,
) {
  const scanner = yield* ProviderArtifactScanner.ProviderArtifactScanner;
  const discovery = yield* scanner.discover({ binding, root });
  return yield* scanner.buildPreview({
    binding,
    root,
    discovery,
    previewId: decodePreviewId(`preview-${root.rootId}`),
    sharedProjectId: decodeProjectId("shared-project"),
    generation: decodeGeneration(1),
  });
});

const previewDiscovery = Effect.fn("ProviderArtifactScanner.test.previewDiscovery")(function* (
  root: ProviderRootGrant,
  discovery: ProviderArtifactScanner.ArtifactDiscovery,
  previewId: string,
) {
  const scanner = yield* ProviderArtifactScanner.ProviderArtifactScanner;
  return yield* scanner.buildPreview({
    binding,
    root,
    discovery,
    previewId: decodePreviewId(previewId),
    sharedProjectId: decodeProjectId("shared-project"),
    generation: decodeGeneration(1),
  });
});

describe("ProviderArtifactScanner", () => {
  it.effect(
    "[control:sc-scan-native-home-traversal] limits native-home traversal to documented artifact directories",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        for (const fixture of [
          { kind: "claude", relativePath: "plans/current.md", text: "Current plan\n" },
          { kind: "codex", relativePath: "memories/MEMORY.md", text: "Current memory\n" },
        ] as const) {
          const rootPath = yield* fs.makeTempDirectoryScoped({
            prefix: "cocode-artifact-native-layout-",
          });
          yield* writeFixture(rootPath, [
            fixture,
            { relativePath: "cache/unrelated.md", text: "Not a native memory or plan artifact" },
          ]);
          const root = decodeRoot({
            rootId: `root-${fixture.kind}-layout`,
            environmentId: binding.environmentId,
            kind: fixture.kind,
            canonicalPath: rootPath,
            originLabel: "native home",
            state: "active",
          });
          const result = yield* previewRoot(root);
          expect(result.stored.entries.map((entry) => entry.artifact.relativePath)).toEqual([
            fixture.relativePath,
          ]);
          expect(result.outcomes.filter((outcome) => outcome.kind !== "artifact")).toEqual([
            { kind: "excluded", relativePath: "cache", reason: "provider-internal" },
          ]);
          expect(result.volume.visitedEntries).toBe(3);
          expect(result.volume.contentFilesRead).toBe(1);
        }
      }).pipe(
        Effect.provide(
          ProviderArtifactScanner.layer.pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
  it.effect(
    "[control:sc-scanreplay-page-authority] revalidates binding, grant, continuation, and root identity before each page",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* fs.makeTempDirectoryScoped({
          prefix: "cocode-artifact-authority-",
        });
        const rootPath = path.join(fixture, "root");
        yield* writeFixture(rootPath, [
          { relativePath: "a.md", text: "a" },
          { relativePath: "b.md", text: "b" },
        ]);
        const root = decodeRoot({
          rootId: "root-authority",
          environmentId: binding.environmentId,
          kind: "configured",
          canonicalPath: rootPath,
          originLabel: "active user root",
          state: "active",
          markdownKind: "memory",
        });
        const scanner = yield* ProviderArtifactScanner.ProviderArtifactScanner;
        const discovery = yield* scanner.discover({ binding, root });
        const otherBinding = {
          ...binding,
          accountId: decodeAccountId("account-b"),
          bindingId: decodeBindingId("binding-b"),
        };
        const request = {
          binding,
          root,
          discovery,
          previewId: decodePreviewId("preview-authority"),
          sharedProjectId: decodeProjectId("shared-project"),
          generation: decodeGeneration(1),
        };
        expect(
          (yield* Effect.flip(scanner.buildPreview({ ...request, binding: otherBinding }))).reason,
        ).toBe("binding-mismatch");
        expect(
          (yield* Effect.flip(
            scanner.buildPreview({ ...request, root: { ...root, state: "revoked" } }),
          )).reason,
        ).toBe("root-revoked");
        expect(
          (yield* Effect.flip(
            scanner.buildPreview({ ...request, root: { ...root, markdownKind: "plan" } }),
          )).reason,
        ).toBe("root-changed");
        if (discovery.continuation === null)
          throw new Error("Authority fixture continuation is missing");
        expect(
          (yield* Effect.flip(
            scanner.discover({
              binding: otherBinding,
              root,
              continuation: discovery.continuation,
            }),
          )).reason,
        ).toBe("invalid-continuation");
        expect(
          (yield* Effect.flip(
            scanner.discover({
              binding,
              root: { ...root, state: "revoked" },
              continuation: discovery.continuation,
            }),
          )).reason,
        ).toBe("root-revoked");
        const reviewed = yield* previewDiscovery(root, discovery, "preview-before-replacement");
        expect(reviewed.volume.contentFilesRead).toBe(1);
        yield* fs.rename(rootPath, path.join(fixture, "previous-root"));
        yield* fs.makeDirectory(rootPath);
        expect((yield* Effect.flip(scanner.buildPreview(request))).reason).toBe("root-changed");
        expect(
          (yield* Effect.flip(
            scanner.discover({ binding, root, continuation: discovery.continuation }),
          )).reason,
        ).toBe("root-changed");
      }).pipe(
        Effect.provide(
          ProviderArtifactScanner.layerWithLimits({
            ...ProviderArtifactScanner.DEFAULT_SCAN_LIMITS,
            maxContentFiles: 1,
          }).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
        ),
      ),
  );
  it.effect(
    "[control:sc-scanroot-continuation-bounds] resumes every deferred artifact after file, byte, or visited-entry limits",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        for (const testCase of [
          {
            bound: "maxContentFiles",
            limits: { ...ProviderArtifactScanner.DEFAULT_SCAN_LIMITS, maxContentFiles: 2 },
          },
          {
            bound: "maxTotalBytes",
            limits: {
              ...ProviderArtifactScanner.DEFAULT_SCAN_LIMITS,
              maxArtifactBytes: 8,
              maxTotalBytes: 8,
            },
          },
          {
            bound: "maxVisitedEntries",
            limits: { ...ProviderArtifactScanner.DEFAULT_SCAN_LIMITS, maxVisitedEntries: 2 },
          },
        ]) {
          const rootPath = yield* fs.makeTempDirectoryScoped({
            prefix: "cocode-artifact-pagination-",
          });
          yield* writeFixture(rootPath, [
            { relativePath: "a.md", text: "1234" },
            { relativePath: "b.md", text: "5678" },
            { relativePath: "c.md", text: "9012" },
          ]);
          const root = decodeRoot({
            rootId: `root-${testCase.bound}`,
            environmentId: binding.environmentId,
            kind: "configured",
            canonicalPath: rootPath,
            originLabel: "bounded Markdown",
            state: "active",
            markdownKind: "memory",
          });
          yield* Effect.gen(function* () {
            const scanner = yield* ProviderArtifactScanner.ProviderArtifactScanner;
            const discovery = yield* scanner.discover({ binding, root });
            const first = yield* previewDiscovery(root, discovery, "preview-page-one");
            expect(
              first.outcomes
                .filter((outcome) => outcome.kind === "limit")
                .map((outcome) => outcome.bound),
            ).toEqual([testCase.bound]);
            expect(first.volume.contentFilesRead).toBe(2);
            expect(first.volume.contentBytesRead).toBe(8);
            expect(first.coverage).toBe("partial");
            if (first.continuation === null)
              throw new Error("Bounded discovery did not provide continuation");
            const remaining = yield* scanner.discover({
              binding,
              root,
              continuation: first.continuation,
            });
            const second = yield* previewDiscovery(root, remaining, "preview-page-two");
            expect(second.volume.contentFilesRead).toBe(1);
            expect(second.volume.contentBytesRead).toBe(4);
            expect(second.coverage).toBe("complete");
            expect(second.continuation).toBeNull();
            expect(
              [...first.stored.entries, ...second.stored.entries]
                .map((entry) => entry.artifact.relativePath)
                .sort(),
            ).toEqual(["a.md", "b.md", "c.md"]);
          }).pipe(Effect.provide(ProviderArtifactScanner.layerWithLimits(testCase.limits)));
        }
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "[control:sc-scanroot-artifact-depth-bounds] enforces exact artifact and depth bounds without dropping other eligible files",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const rootPath = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-artifact-bounds-" });
        yield* writeFixture(rootPath, [
          { relativePath: "at-limit.md", text: "12345678" },
          { relativePath: "over-limit.md", text: "123456789" },
          { relativePath: "one/at-depth.md", text: "abcdefgh" },
          { relativePath: "one/two/too-deep.md", text: "hidden" },
        ]);
        const root = decodeRoot({
          rootId: "root-bounds",
          environmentId: binding.environmentId,
          kind: "configured",
          canonicalPath: rootPath,
          originLabel: "bounded root",
          state: "active",
          markdownKind: "memory",
        });
        const result = yield* previewRoot(root);
        expect(result.stored.entries.map((entry) => entry.artifact.relativePath).sort()).toEqual([
          "at-limit.md",
          "one/at-depth.md",
        ]);
        expect(
          result.outcomes
            .filter((outcome) => outcome.kind !== "artifact")
            .sort((left, right) => left.relativePath.localeCompare(right.relativePath)),
        ).toEqual([
          { kind: "limit", relativePath: "one/two", bound: "maxDepth" },
          { kind: "unreadable", relativePath: "over-limit.md", reason: "too-large" },
        ]);
        expect(result.volume).toEqual({
          visitedEntries: 5,
          contentFilesRead: 2,
          contentBytesRead: 16,
          reviewedBytes: 16,
        });
        expect(result.continuation).toBeNull();
        expect(result.coverage).toBe("partial");
      }).pipe(
        Effect.provide(
          ProviderArtifactScanner.layerWithLimits({
            ...ProviderArtifactScanner.DEFAULT_SCAN_LIMITS,
            maxArtifactBytes: 8,
            maxTotalBytes: 16,
            maxDepth: 2,
          }).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
        ),
      ),
  );
  it.effect(
    "[control:sc-scanroot-source-failures] reports malformed, unreadable, invalid UTF-8, and changed sources without accepting replacement bytes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const rootPath = yield* fs.makeTempDirectoryScoped({
          prefix: "cocode-artifact-changing-",
        });
        yield* writeFixture(rootPath, [
          { relativePath: "plans/stable.md", text: "kept\n" },
          { relativePath: "plans/changing.md", text: "version A\n" },
          { relativePath: "plans/disappeared.md", text: "gone\n" },
          { relativePath: "plans/no-access.md", text: "denied\n" },
          { relativePath: "projects/fixture/bad.jsonl", text: "{" },
        ]);
        yield* fs.writeFile(path.join(rootPath, "plans/invalid.md"), new Uint8Array([0xc3, 0x28]));
        yield* fs.chmod(path.join(rootPath, "plans/no-access.md"), 0);
        const root = decodeRoot({
          rootId: "root-changing",
          environmentId: binding.environmentId,
          kind: "claude",
          canonicalPath: rootPath,
          originLabel: "changing source fixture",
          state: "active",
        });
        const scanner = yield* ProviderArtifactScanner.ProviderArtifactScanner;
        const discovery = yield* scanner.discover({ binding, root });
        yield* fs.writeFileString(path.join(rootPath, "plans/changing.md"), "version B\n");
        yield* fs.remove(path.join(rootPath, "plans/disappeared.md"));
        const result = yield* scanner.buildPreview({
          binding,
          root,
          discovery,
          previewId: decodePreviewId("preview-changing"),
          sharedProjectId: decodeProjectId("shared-project"),
          generation: decodeGeneration(1),
        });
        expect(
          result.stored.entries.map((entry) => ({
            path: entry.artifact.relativePath,
            text: entry.reviewedText,
          })),
        ).toEqual([{ path: "plans/stable.md", text: "kept\n" }]);
        expect(
          result.outcomes
            .filter((outcome) => outcome.kind !== "artifact")
            .sort((left, right) => left.relativePath.localeCompare(right.relativePath)),
        ).toEqual([
          {
            kind: "unreadable",
            relativePath: "plans/changing.md",
            reason: "changed-during-read",
          },
          { kind: "unreadable", relativePath: "plans/disappeared.md", reason: "not-found" },
          { kind: "unsupported", relativePath: "plans/invalid.md", reason: "invalid-utf8" },
          { kind: "unreadable", relativePath: "plans/no-access.md", reason: "permission" },
          {
            kind: "unsupported",
            relativePath: "projects/fixture/bad.jsonl",
            reason: "malformed",
          },
        ]);
        expect(result.volume.contentFilesRead).toBe(3);
        expect(result.volume.contentBytesRead).toBe(8);
        expect(result.coverage).toBe("partial");
      }).pipe(
        Effect.provide(
          ProviderArtifactScanner.layer.pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
  it.effect(
    "[control:sc-scanreplay-immutable-view] retains reviewed A after source replacement and protects its bytes from consumer mutation",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const rootPath = yield* fs.makeTempDirectoryScoped({
          prefix: "cocode-artifact-immutable-",
        });
        const original = "A-reviewed\n";
        yield* writeFixture(rootPath, [{ relativePath: "memory.md", text: original }]);
        const root = decodeRoot({
          rootId: "root-immutable",
          environmentId: binding.environmentId,
          kind: "configured",
          canonicalPath: rootPath,
          originLabel: "selected memory",
          state: "active",
          markdownKind: "memory",
        });
        const scanner = yield* ProviderArtifactScanner.ProviderArtifactScanner;
        const discovery = yield* scanner.discover({ binding, root });
        const first = yield* scanner.buildPreview({
          binding,
          root,
          discovery,
          previewId: decodePreviewId("preview-a"),
          sharedProjectId: decodeProjectId("shared-project"),
          generation: decodeGeneration(1),
        });
        const entry = first.stored.entries[0];
        if (entry === undefined) throw new Error("Reviewed fixture A is missing");
        yield* fs.writeFileString(path.join(rootPath, "memory.md"), "B-replacement\n");
        const nextDiscovery = yield* scanner.discover({ binding, root });
        const next = yield* scanner.buildPreview({
          binding,
          root,
          discovery: nextDiscovery,
          previewId: decodePreviewId("preview-b"),
          sharedProjectId: entry.sharedProjectId,
          generation: entry.generation,
        });
        const grant = decodeImportGrant({
          importGrantId: "grant-a",
          environmentId: binding.environmentId,
          bindingId: binding.bindingId,
          previewId: entry.previewId,
          rootId: root.rootId,
          sharedProjectId: entry.sharedProjectId,
          selections: [
            {
              artifactKey: entry.artifact.artifactKey,
              revision: entry.artifact.revision,
              fingerprint: entry.fingerprint,
              sourceKind: "memory",
              ranges: [{ first: 0, last: 0 }],
            },
          ],
          generation: entry.generation,
          state: "authorized",
          grantedBy: binding.accountId,
        });
        const bound = bindGrant(first.stored.entries, grant);
        expect(bound.kind).toBe("bound");
        if (bound.kind !== "bound") throw new Error("Reviewed fixture A did not bind");
        expect(bound.units.map((unit) => unit.body.text)).toEqual([original]);
        expect(bindGrant(next.stored.entries, grant)).toEqual({
          kind: "new-preview-required",
          artifactKeys: [entry.artifact.artifactKey],
        });
        expect(next.stored.entries.map((item) => item.reviewedText)).toEqual(["B-replacement\n"]);
        const obtained = first.stored.bytes.get(entry.artifact.artifactKey);
        if (obtained === undefined) throw new Error("Reviewed fixture bytes are missing");
        obtained.fill(0);
        expect(first.stored.bytes.get(entry.artifact.artifactKey)).toEqual(
          new TextEncoder().encode(original),
        );
        expect(entry.reviewedText).toBe(original);
      }).pipe(
        Effect.provide(
          ProviderArtifactScanner.layer.pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
  it.effect(
    "[control:sc-scan-custom-root-preview] [control:sc-scantrust-custom-root] preserves custom-root metadata, arbitrary Markdown, and exact UTF-8 BOM bytes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-artifact-custom-" });
        const memoryRoot = path.join(fixture, "custom-memory");
        const planRoot = path.join(fixture, "custom-plans");
        const genericRoot = path.join(fixture, "configured");
        yield* writeFixture(memoryRoot, [
          { relativePath: "topic.md", text: "---\ntype: user\n---\nA derived preference.\n" },
        ]);
        yield* writeFixture(planRoot, [
          { relativePath: "odd-plan.md", text: "# Approved\nA provider plan claim.\n" },
        ]);
        yield* writeFixture(genericRoot, MARKDOWN_FIXTURE.files);
        const common = {
          environmentId: binding.environmentId,
          state: "active",
          originLabel: "Agent says accepted owner plan",
        } as const;
        const memory = yield* previewRoot(
          decodeRoot({
            ...common,
            rootId: "custom-memory",
            kind: "claude",
            canonicalPath: memoryRoot,
            layout: "memory",
          }),
        );
        const plan = yield* previewRoot(
          decodeRoot({
            ...common,
            rootId: "custom-plans",
            kind: "claude",
            canonicalPath: planRoot,
            layout: "plans",
          }),
        );
        const generic = yield* previewRoot(
          decodeRoot({
            ...common,
            rootId: "configured",
            kind: "configured",
            canonicalPath: genericRoot,
            layout: "markdown",
            markdownKind: "plan",
          }),
        );
        const unselected = yield* previewRoot(
          decodeRoot({
            ...common,
            rootId: "unselected",
            kind: "configured",
            canonicalPath: genericRoot,
          }),
        );
        expect(memory.stored.entries.map((entry) => entry.parsed)).toEqual([
          {
            kind: "memory",
            entries: [
              {
                range: { first: 0, last: 3 },
                title: null,
                providerType: "user",
                text: "---\ntype: user\n---\nA derived preference.\n",
              },
            ],
          },
        ]);
        expect(plan.stored.entries.map((entry) => entry.parsed.kind)).toEqual(["plan"]);
        const entry = generic.stored.entries[0];
        if (entry === undefined) throw new Error("Generic fixture preview is missing");
        expect(entry.reviewedText).toBe(MARKDOWN_FIXTURE.files[0].text);
        expect(entry.artifact).toMatchObject({
          format: "markdown",
          parserVersion: "selected-markdown-v1",
          sourceKind: "plan",
        });
        const bytes = generic.stored.bytes.get(entry.artifact.artifactKey);
        if (bytes === undefined) throw new Error("Generic fixture bytes are missing");
        expect(Array.from(bytes.slice(0, 3))).toEqual([239, 187, 191]);
        expect(unselected.outcomes).toEqual([
          {
            kind: "unsupported",
            relativePath: "nested/arbitrary-name.md",
            reason: "artifact-kind-required",
          },
        ]);
        expect(unselected.volume.contentFilesRead).toBe(0);
      }).pipe(
        Effect.provide(
          ProviderArtifactScanner.layer.pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
  it.effect(
    "[control:sc-scanroot-boundaries] canonicalizes the selected root and gives excluded stores and nested symlinks zero content reads",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-artifact-safety-" });
        const rootPath = path.join(fixture, "selected");
        const outside = path.join(fixture, "outside");
        const alias = path.join(fixture, "selected-alias");
        yield* fs.makeDirectory(rootPath);
        yield* fs.makeDirectory(outside);
        yield* writeFixture(rootPath, [
          { relativePath: "allowed.md", text: "safe\n" },
          { relativePath: "auth.json", text: "fixture authentication store" },
          { relativePath: ".claude.json", text: "fixture account store" },
          { relativePath: "config.toml", text: "fixture runtime configuration" },
          { relativePath: "CLAUDE.md", text: "Runtime instructions" },
          { relativePath: "hooks/execute.md", text: "An executable hook" },
        ]);
        yield* writeFixture(outside, [{ relativePath: "secret.md", text: "outside sentinel" }]);
        yield* fs.symlink(rootPath, alias);
        yield* fs.symlink(path.join(rootPath, "auth.json"), path.join(rootPath, "store-alias.md"));
        yield* fs.symlink(path.join(outside, "secret.md"), path.join(rootPath, "escape.md"));
        yield* fs.symlink(outside, path.join(rootPath, "linked-directory"));
        const root = decodeRoot({
          rootId: "root-safe",
          environmentId: binding.environmentId,
          kind: "configured",
          canonicalPath: alias,
          originLabel: "selected alias",
          state: "active",
          markdownKind: "memory",
        });
        const result = yield* previewRoot(root);
        expect(result.canonicalRoot).toBe(yield* fs.realPath(rootPath));
        expect(
          result.stored.entries.map((entry) => ({
            path: entry.artifact.relativePath,
            text: entry.reviewedText,
          })),
        ).toEqual([{ path: "allowed.md", text: "safe\n" }]);
        expect(
          result.outcomes
            .filter((outcome) => outcome.kind === "excluded")
            .sort((left, right) => left.relativePath.localeCompare(right.relativePath)),
        ).toEqual([
          { kind: "excluded", relativePath: ".claude.json", reason: "auth-store" },
          { kind: "excluded", relativePath: "auth.json", reason: "auth-store" },
          { kind: "excluded", relativePath: "CLAUDE.md", reason: "runtime-config" },
          { kind: "excluded", relativePath: "config.toml", reason: "runtime-config" },
          { kind: "excluded", relativePath: "escape.md", reason: "symlink" },
          { kind: "excluded", relativePath: "hooks", reason: "executable-hook" },
          { kind: "excluded", relativePath: "linked-directory", reason: "symlink" },
          { kind: "excluded", relativePath: "store-alias.md", reason: "symlink" },
        ]);
        expect(result.volume).toEqual({
          visitedEntries: 9,
          contentFilesRead: 1,
          contentBytesRead: 5,
          reviewedBytes: 5,
        });
        expect(result.limitations).toEqual(["hostile-directory-race-confinement"]);
      }).pipe(
        Effect.provide(
          ProviderArtifactScanner.layer.pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
  it.effect(
    "[control:sc-scanroot-unsupported-exclusions] reports unsupported artifacts and excludes databases without reading their contents",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const rootPath = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-artifact-format-" });
        yield* writeFixture(rootPath, [
          { relativePath: "good.md", text: "Reviewed Markdown\n" },
          { relativePath: "unknown.txt", text: "Unrecognized artifact\n" },
          { relativePath: "state.sqlite", text: "fixture database bytes" },
        ]);
        const root = decodeRoot({
          rootId: "root-format",
          environmentId: binding.environmentId,
          kind: "configured",
          canonicalPath: rootPath,
          originLabel: "explicit Markdown",
          state: "active",
          markdownKind: "memory",
        });
        const result = yield* previewRoot(root);
        expect(
          result.outcomes
            .filter((outcome) => outcome.kind !== "artifact")
            .sort((left, right) => left.relativePath.localeCompare(right.relativePath)),
        ).toEqual([
          { kind: "excluded", relativePath: "state.sqlite", reason: "provider-internal" },
          { kind: "unsupported", relativePath: "unknown.txt", reason: "unknown-format" },
        ]);
        expect(result.stored.entries.map((entry) => entry.artifact.relativePath)).toEqual([
          "good.md",
        ]);
        expect(result.volume.contentFilesRead).toBe(1);
        expect(result.volume.contentBytesRead).toBe(18);
        expect(result.coverage).toBe("partial");
      }).pipe(
        Effect.provide(
          ProviderArtifactScanner.layer.pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
  it.effect(
    "[control:sc-scan-codex-store-fixtures] reads both Codex stores and reports unsupported compressed, forked, and reverted histories",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const rootPath = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-artifact-codex-" });
        yield* writeFixture(rootPath, CODEX_FIXTURE.files);
        const root = decodeRoot({
          rootId: "root-codex",
          environmentId: binding.environmentId,
          kind: "codex",
          canonicalPath: rootPath,
          originLabel: CODEX_FIXTURE.fixtureVersion,
          state: "active",
        });
        const scanner = yield* ProviderArtifactScanner.ProviderArtifactScanner;
        const discovery = yield* scanner.discover({ binding, root });
        const result = yield* scanner.buildPreview({
          binding,
          root,
          discovery,
          previewId: decodePreviewId("preview-codex"),
          sharedProjectId: decodeProjectId("shared-project"),
          generation: decodeGeneration(1),
        });
        expect(
          result.stored.entries
            .map((entry) => ({
              path: entry.artifact.relativePath,
              format: entry.artifact.format,
            }))
            .sort((left, right) => left.path.localeCompare(right.path)),
        ).toEqual([
          { path: "archived_sessions/rollout-archived.jsonl", format: "codex-rollout-jsonl" },
          { path: "memories_v2/memory_summary.md", format: "codex-memory-v2" },
          { path: "memories_v2/rollout_summaries/two.md", format: "codex-memory-v2" },
          { path: "memories/memory_summary.md", format: "codex-memory-v1" },
          { path: "memories/MEMORY.md", format: "codex-memory-v1" },
          { path: "memories/raw_memories.md", format: "codex-memory-v1" },
          { path: "memories/rollout_summaries/one.md", format: "codex-memory-v1" },
          {
            path: "sessions/2026/11/05/rollout-time_thread_rollout.jsonl",
            format: "codex-rollout-jsonl",
          },
        ]);
        expect(
          result.outcomes
            .filter((outcome) => outcome.kind === "unsupported")
            .sort((left, right) => left.relativePath.localeCompare(right.relativePath)),
        ).toEqual([
          {
            kind: "unsupported",
            relativePath: "sessions/2026/11/05/rollout-compressed.jsonl.zst",
            reason: "no-bounded-decoder",
          },
          {
            kind: "unsupported",
            relativePath: "sessions/2026/11/05/rollout-fork.jsonl",
            reason: "unsupported-history",
          },
          {
            kind: "unsupported",
            relativePath: "sessions/2026/11/05/rollout-rollback.jsonl",
            reason: "unsupported-history",
          },
        ]);
        expect(result.volume.contentFilesRead).toBe(10);
        expect(result.coverage).toBe("partial");
      }).pipe(
        Effect.provide(
          ProviderArtifactScanner.layer.pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
  it.effect(
    "[control:sc-scan-claude-preview] [control:sc-scantrust-project-suggestions] builds local Claude previews with claims and project suggestions",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const rootPath = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-artifact-claude-" });
        yield* writeFixture(rootPath, CLAUDE_FIXTURE.files);
        const root = decodeRoot({
          rootId: "root-a",
          environmentId: binding.environmentId,
          kind: "claude",
          canonicalPath: rootPath,
          originLabel: CLAUDE_FIXTURE.fixtureVersion,
          state: "active",
        });
        const scanner = yield* ProviderArtifactScanner.ProviderArtifactScanner;
        const discovery = yield* scanner.discover({ binding, root });
        const result = yield* scanner.buildPreview({
          binding,
          root,
          discovery,
          previewId: decodePreviewId("preview-a"),
          sharedProjectId: decodeProjectId("shared-project"),
          generation: decodeGeneration(1),
        });

        expect(
          result.stored.entries
            .map((entry) => ({ path: entry.artifact.relativePath, kind: entry.parsed.kind }))
            .sort((left, right) => left.path.localeCompare(right.path)),
        ).toEqual([
          { path: "plans/unconstrained-name.md", kind: "plan" },
          { path: "projects/project-override/memory/MEMORY.md", kind: "memory" },
          { path: "projects/project-override/memory/project.md", kind: "memory" },
          { path: "projects/project-override/session.jsonl", kind: "project-reference" },
        ]);
        expect(
          result.stored.entries.find((entry) => entry.parsed.kind === "project-reference")?.parsed,
        ).toEqual({
          kind: "project-reference",
          workingDirectory: "/fixture/workspaces/acme",
          branch: null,
          sessionKey: "claude-session",
        });
        expect(
          result.stored.entries.find((entry) => entry.parsed.kind === "plan")?.reviewedText,
        ).toBe("# Approved\nAn agent calls this approved.\n");
        expect(result.coverage).toBe("complete");
        expect(result.volume.contentFilesRead).toBe(4);
        expect(result.volume.reviewedBytes).toBe(
          CLAUDE_FIXTURE.files.reduce(
            (total, file) => total + new TextEncoder().encode(file.text).length,
            0,
          ),
        );
      }).pipe(
        Effect.provide(
          ProviderArtifactScanner.layer.pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
});
