import { expect, it, vi } from "vite-plus/test";

import { Route } from "../../routes/_chat.workflows";

vi.mock("./WorkflowsPage", () => ({ WorkflowsPage: () => null }));

it("[control:sync-fix-50438] keeps workflow URL identities explicit and stops before a partial flag or joined emoji", () => {
  const validate = Route.options.validateSearch;
  if (typeof validate !== "function") throw new Error("Missing workflow search validator");
  const prefix = "x".repeat(198);
  const file = prefix + "🇩🇪.yaml";
  expect(validate({ env: prefix + "🇩🇪", run: prefix + "👩‍💻", file })).toMatchObject({
    env: prefix,
    run: prefix,
    file,
  });
  const mark = "a" + "\u0301".repeat(201);
  expect(validate({ env: mark, run: " " })).toMatchObject({
    env: mark.slice(0, 200),
    run: undefined,
  });
  const full = "w".repeat(196) + "🇩🇪";
  expect(validate({ env: full + "x", run: 3 })).toMatchObject({ env: full, run: undefined });
});
