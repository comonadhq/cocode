import * as NodeFS from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

import { buildCoCodeProjectFileJsonSchema } from "./cocodeProjectFile.ts";

// The web app serves this file at COCODE_PROJECT_FILE_SCHEMA_URL.
const servedSchemaPath = fileURLToPath(
  new URL("../../../apps/web/public/schema/cocode.json", import.meta.url),
);

it("keeps the served cocode.json schema in sync", () => {
  expect(JSON.parse(NodeFS.readFileSync(servedSchemaPath, "utf8"))).toEqual(
    buildCoCodeProjectFileJsonSchema(),
  );
});
