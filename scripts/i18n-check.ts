#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const generators = {
  "apps/web": ["node_modules/gt/bin/main.js", "generate"],
  "apps/mobile": ["node_modules/gt/bin/main.js", "generate"],
  "apps/desktop": ["scripts/i18n-generate.mjs"],
};
const root = NodePath.resolve(import.meta.dirname, "..");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readObject(path: string): Record<string, unknown> {
  const value: unknown = JSON.parse(NodeFS.readFileSync(path, "utf8"));
  if (!isRecord(value)) throw new Error(`Expected a JSON object in ${path}`);
  return value;
}

function checkCatalogs([app, generator]: [string, string[]]): string[] {
  const appDir = NodePath.join(root, app);
  const config = readObject(NodePath.join(appDir, "gt.config.json"));
  const { defaultLocale, locales, files } = config;
  if (
    typeof defaultLocale !== "string" ||
    !Array.isArray(locales) ||
    !locales.every((locale) => typeof locale === "string") ||
    !isRecord(files) ||
    !isRecord(files.gt) ||
    typeof files.gt.output !== "string"
  ) {
    throw new Error(`Invalid GT catalog configuration in ${app}`);
  }

  const catalogDir = NodePath.join(appDir, NodePath.dirname(files.gt.output));
  const sourceFile = `${defaultLocale}.json`;
  const source = readObject(NodePath.join(catalogDir, sourceFile));
  const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cocode-i18n-check-"));
  try {
    const scratchConfig = NodePath.join(scratch, "gt.config.json");
    NodeFS.writeFileSync(
      scratchConfig,
      JSON.stringify({
        ...config,
        locales: [],
        files: { gt: { output: NodePath.join(scratch, "[locale].json") } },
      }),
    );
    const generation = NodeChildProcess.spawnSync(
      process.execPath,
      [...generator, "--config", scratchConfig],
      { cwd: appDir, encoding: "utf8" },
    );
    if (generation.status !== 0) {
      return [
        `${app}: GT generation failed\n${generation.error ?? ""}\n${generation.stdout ?? ""}${generation.stderr ?? ""}`,
      ];
    }

    const problems: string[] = [];
    const generated = readObject(NodePath.join(scratch, sourceFile));
    for (const [key, text] of Object.entries(generated)) {
      if (!Object.hasOwn(source, key)) {
        problems.push(`${app}: ${sourceFile} is missing ${key} ${JSON.stringify(text)}`);
      } else if (!NodeUtil.isDeepStrictEqual(source[key], text)) {
        problems.push(`${app}: ${sourceFile} has different source text for ${key}`);
      }
    }
    for (const key of Object.keys(source)) {
      if (!Object.hasOwn(generated, key)) {
        problems.push(
          `${app}: ${sourceFile} has stale entry ${key} ${JSON.stringify(source[key])}`,
        );
      }
    }
    for (const locale of locales) {
      const localeFile = `${locale}.json`;
      const catalog = readObject(NodePath.join(catalogDir, localeFile));
      for (const key of Object.keys(source)) {
        if (!Object.hasOwn(catalog, key)) {
          problems.push(`${app}: ${localeFile} is missing ${key} ${JSON.stringify(source[key])}`);
        }
      }
      for (const key of Object.keys(catalog)) {
        if (!Object.hasOwn(source, key)) {
          problems.push(`${app}: ${localeFile} has ${key}, which ${sourceFile} lacks`);
        }
      }
    }
    return problems;
  } finally {
    NodeFS.rmSync(scratch, { recursive: true, force: true });
  }
}

const problems = Object.entries(generators).flatMap(checkCatalogs);
if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error("\nRun vp run i18n:generate in the app and update all locale catalogs.");
  process.exitCode = 1;
} else {
  console.log(`i18n catalogs match the source in ${Object.keys(generators).join(", ")}.`);
}
