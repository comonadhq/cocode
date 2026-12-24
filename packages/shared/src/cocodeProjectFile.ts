import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  CoCodeProjectFile,
  COCODE_PROJECT_FILE_SCHEMA_URL,
} from "@cocode/contracts/cocodeProjectFile";

import { fromLenientJson } from "./schemaJson.ts";

export const CoCodeProjectFileFromJson = fromLenientJson(CoCodeProjectFile);

const decodeCoCodeProjectFile = Schema.decodeExit(CoCodeProjectFileFromJson);

export function parseCoCodeProjectFile(contents: string): CoCodeProjectFile | null {
  const decoded = decodeCoCodeProjectFile(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}

export function buildCoCodeProjectFileJsonSchema(): Record<string, unknown> {
  const document = Schema.toJsonSchemaDocument(CoCodeProjectFile, { onExcessProperty: "error" });
  const jsonSchema: Record<string, unknown> = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: COCODE_PROJECT_FILE_SCHEMA_URL,
    ...document.schema,
  };
  if (document.definitions && Object.keys(document.definitions).length > 0) {
    jsonSchema.$defs = document.definitions;
  }
  return jsonSchema;
}
