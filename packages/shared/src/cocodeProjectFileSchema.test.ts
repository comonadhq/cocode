import { expect, it } from "vite-plus/test";

// The web app serves this file at COCODE_PROJECT_FILE_SCHEMA_URL.
import servedSchema from "../../../apps/web/public/schema/cocode.json" with { type: "json" };
import { buildCoCodeProjectFileJsonSchema } from "./cocodeProjectFile.ts";

it("[control:int-project-schema-sync] keeps the served cocode.json schema in sync", () => {
  expect(servedSchema).toEqual(buildCoCodeProjectFileJsonSchema());
});
