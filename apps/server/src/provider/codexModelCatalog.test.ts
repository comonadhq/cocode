import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, type ServerProviderModel } from "@cocode/contracts";
import type * as ModelCatalog from "@cocode/provider-core/server/ModelCatalog";

import { BUNDLED_MODEL_MANIFEST, resolveProviderCatalog } from "./ModelManifest.ts";
import { applyCodexModelCatalog } from "./codexModelCatalog.ts";

const model = (overrides: Partial<ServerProviderModel>): ServerProviderModel => ({
  slug: "gpt-test",
  name: "GPT Test",
  isCustom: false,
  capabilities: null,
  ...overrides,
});

const entry = (
  overrides: Partial<ModelCatalog.ProviderCatalogModel> & { readonly slug: string },
): ModelCatalog.ProviderCatalogModel => ({
  name: overrides.slug,
  status: "current",
  capabilities: null,
  adapter: undefined,
  profileAdapter: undefined,
  ...overrides,
});

const catalog: ModelCatalog.ProviderCatalog = {
  defaultChatModel: undefined,
  models: [
    entry({
      slug: "gpt-next",
      name: "GPT Next",
      badge: "new",
      adapter: { codex: { minVersion: "1.2.0" } },
    }),
    entry({ slug: "gpt-unversioned" }),
    entry({ slug: "gpt-retired", status: "legacy", adapter: { codex: { minVersion: "1.2.0" } } }),
  ],
};

const draft = (version: string | null, models: ReadonlyArray<ServerProviderModel> = []) => ({
  enabled: true,
  installed: true,
  version,
  status: "ready" as const,
  auth: { status: "authenticated" as const },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models,
  slashCommands: [],
  skills: [],
});

describe("applyCodexModelCatalog", () => {
  it("[control:sync-codex] keeps the discovered default when only a custom model matches the catalog preference", () => {
    const fallback = model({ slug: "gpt-6-astra", isDefault: true });
    const custom = model({ slug: "gpt-6.3-astra", isCustom: true });
    const current = draft("0.177.2", [fallback, custom]);
    const preferred = {
      defaultChatModel: custom.slug,
      models: [entry({ slug: custom.slug, adapter: { codex: { minVersion: "0.177.3" } } })],
    };
    assert.deepStrictEqual(applyCodexModelCatalog(current, preferred), current);
    assert.deepStrictEqual(applyCodexModelCatalog(current, undefined), current);
    const previous = draft(current.version, [fallback]);
    const bundled = resolveProviderCatalog(
      BUNDLED_MODEL_MANIFEST,
      ProviderDriverKind.make("codex"),
      0,
    );
    const oldCli = applyCodexModelCatalog(previous, bundled ?? undefined);
    assert.deepStrictEqual(oldCli.models, previous.models);
    assert.deepStrictEqual(
      oldCli.updateRequiredModels?.find((item) => item.slug === custom.slug),
      {
        slug: custom.slug,
        name: "GPT-6.3 Astra",
        minVersion: "0.177.3",
      },
    );
    assert.deepStrictEqual(applyCodexModelCatalog(previous, preferred), {
      ...previous,
      updateRequiredModels: [{ slug: custom.slug, name: custom.slug, minVersion: "0.177.3" }],
    });
  });

  it("names current models that need a newer Codex and are missing from discovery", () => {
    assert.deepStrictEqual(applyCodexModelCatalog(draft("1.1.9"), catalog).updateRequiredModels, [
      { slug: "gpt-next", name: "GPT Next", badge: "new", minVersion: "1.2.0" },
    ]);
    for (const result of [
      applyCodexModelCatalog(draft("1.2.0"), catalog),
      applyCodexModelCatalog(draft("1.1.9", [model({ slug: "openai.gpt-next" })]), catalog),
      applyCodexModelCatalog(draft(null), catalog),
      applyCodexModelCatalog(draft("1.1.9", [model({ slug: "gpt-next" })]), {
        ...catalog,
        models: [{ ...catalog.models[0]!, slug: "openai.gpt-next" }],
      }),
    ]) {
      assert.isUndefined(result.updateRequiredModels);
    }
  });
});
