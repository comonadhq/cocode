import { expect, it } from "vite-plus/test";
import { makeModelResolver } from "./modelNames.ts";

it("[control:sync018-private-model] omits a private deployment name and resolves its known alias", () => {
  const resolve = makeModelResolver(new Map([["private-alias", "gpt-6.3-astra"]]), []);
  expect(resolve("internal-unannounced-model")).toBeNull();
  expect(resolve("private-alias")?.slug).toBe("gpt-6.3-astra");
});
