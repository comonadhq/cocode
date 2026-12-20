"use strict";

// Precede expo-widgets so its reverse-ordered mods create and wipe ExpoWidgetsTarget before
// HomeWidget sources, App Intents, bundle entries, and Info.plist keys are installed.

const fs = require("fs");
const path = require("path");
const {
  withAppDelegate,
  withDangerousMod,
  withInfoPlist,
  withXcodeProject,
} = require("expo/config-plugins");

const WIDGET_TARGET_NAME = "ExpoWidgetsTarget";
const MIN_WIDGET_DEPLOYMENT_TARGET = "18.0";
const TEMPLATE_ROOT = path.join(__dirname, "home-widgets-ios");

const WIDGET_SWIFT_FILES = [
  "HomeWidget.swift",
  "HomeWidgetInteractions.swift",
  "HomeWidgetModels.swift",
];

const SHARED_INTENT_FILES = [
  "CoCodeIntents/CoCodeAppShortcuts.swift",
  "CoCodeIntents/CoCodeEntities.swift",
  "CoCodeIntents/CoCodeIntentCatalog.swift",
  "CoCodeIntents/CoCodeIntentDispatch.swift",
  "CoCodeIntents/CoCodeIntents.swift",
];

const APP_BRIDGE_FILE = "CoCodeIntentsBridge.swift";

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function upsertInfoPlistString(xml, key, value) {
  const escapedValue = escapeXml(value);
  const existingPattern = new RegExp(
    `(<key>${escapeRegExp(key)}<\\/key>\\s*<string>)[^<]*(<\\/string>)`,
  );
  if (existingPattern.test(xml)) {
    return xml.replace(existingPattern, `$1${escapedValue}$2`);
  }
  const closingDictPattern = /<\/dict>(\s*<\/plist>)/;
  if (!closingDictPattern.test(xml)) {
    throw new Error(`Could not find root </dict> in Info.plist while setting ${key}.`);
  }
  return xml.replace(
    closingDictPattern,
    `\t<key>${key}</key>\n\t<string>${escapedValue}</string>\n</dict>$1`,
  );
}

function patchWidgetBundleSwift(source) {
  if (/\bHomeWidget\s*\(\s*\)/.test(source)) {
    return source;
  }
  const bodyPattern =
    /((?:@WidgetBundleBuilder\s+)?(?:public\s+)?var\s+body\s*:\s*some\s+Widget\s*\{\r?\n)([ \t]*)/;
  const match = source.match(bodyPattern);
  if (!match) {
    throw new Error("Could not find `var body: some Widget` in the ExpoWidgetsTarget bundle file.");
  }
  const indent = match[2] || "    ";
  return source.replace(bodyPattern, `$1${indent}HomeWidget()\n${indent}`);
}

function patchAppDelegateSwift(source) {
  if (source.includes("CoCodeIntentsBridge.install()")) {
    return source;
  }
  const returnPattern =
    /^([ \t]*)(return\s+super\.application\s*\(\s*application\s*,\s*didFinishLaunchingWithOptions\s*:\s*launchOptions\s*\))/m;
  if (returnPattern.test(source)) {
    return source.replace(returnPattern, "$1CoCodeIntentsBridge.install()\n$1$2");
  }
  const signaturePattern = /(didFinishLaunchingWithOptions[\s\S]*?->\s*Bool\s*\{\r?\n)([ \t]*)/;
  const match = source.match(signaturePattern);
  if (!match) {
    throw new Error("Could not find didFinishLaunchingWithOptions in AppDelegate.swift.");
  }
  const indent = match[2] || "    ";
  return source.replace(signaturePattern, `$1${indent}CoCodeIntentsBridge.install()\n${indent}`);
}

function copyTemplateFile(templateRelativePath, destinationPath) {
  const sourcePath = path.join(TEMPLATE_ROOT, templateRelativePath);
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  fs.copyFileSync(sourcePath, destinationPath);
}

function resolveWidgetBundleFile(widgetDir) {
  for (const fileName of ["index.swift", "ExpoWidgetsBundle.swift"]) {
    const candidate = path.join(widgetDir, fileName);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `No widget bundle Swift file found in ${widgetDir} (expected index.swift or ExpoWidgetsBundle.swift). ` +
      "Register withHomeWidgetsAndIntents before expo-widgets.",
  );
}

function installHomeWidgetsAndIntentsFiles({
  platformProjectRoot,
  projectName,
  groupIdentifier,
  urlScheme,
  widgetTargetName = WIDGET_TARGET_NAME,
}) {
  const widgetDir = path.join(platformProjectRoot, widgetTargetName);
  if (!fs.existsSync(widgetDir)) {
    throw new Error(
      `${widgetTargetName} directory was not generated at ${widgetDir}. ` +
        "Register withHomeWidgetsAndIntents before expo-widgets.",
    );
  }

  for (const relativePath of [...WIDGET_SWIFT_FILES, ...SHARED_INTENT_FILES]) {
    copyTemplateFile(relativePath, path.join(widgetDir, relativePath));
  }

  const widgetBundlePath = resolveWidgetBundleFile(widgetDir);
  const currentBundle = fs.readFileSync(widgetBundlePath, "utf8");
  const patchedBundle = patchWidgetBundleSwift(currentBundle);
  if (patchedBundle !== currentBundle) {
    fs.writeFileSync(widgetBundlePath, patchedBundle);
  }

  const widgetInfoPlistPath = path.join(widgetDir, "Info.plist");
  if (!fs.existsSync(widgetInfoPlistPath)) {
    throw new Error(
      `${widgetTargetName}/Info.plist was not generated at ${widgetInfoPlistPath}. ` +
        "Register withHomeWidgetsAndIntents before expo-widgets.",
    );
  }
  const currentPlist = fs.readFileSync(widgetInfoPlistPath, "utf8");
  const patchedPlist = upsertInfoPlistString(
    upsertInfoPlistString(currentPlist, "COCODE_APP_GROUP", groupIdentifier),
    "COCODE_URL_SCHEME",
    urlScheme,
  );
  if (patchedPlist !== currentPlist) {
    fs.writeFileSync(widgetInfoPlistPath, patchedPlist);
  }

  const appIntentsDir = path.join(platformProjectRoot, projectName, "CoCodeIntents");
  for (const relativePath of SHARED_INTENT_FILES) {
    copyTemplateFile(relativePath, path.join(appIntentsDir, path.basename(relativePath)));
  }
  copyTemplateFile(APP_BRIDGE_FILE, path.join(appIntentsDir, APP_BRIDGE_FILE));
}

function unquote(value) {
  if (typeof value !== "string") return "";
  return value.replace(/^"(.*)"$/, "$1");
}

function quotePbx(value) {
  return /^[A-Za-z0-9._-]+$/.test(value) ? value : `"${value}"`;
}

function stripComments(section) {
  const result = {};
  for (const [key, value] of Object.entries(section || {})) {
    if (!key.endsWith("_comment")) {
      result[key] = value;
    }
  }
  return result;
}

function findNativeTargetByName(xcodeProject, name) {
  const targets = stripComments(xcodeProject.hash.project.objects.PBXNativeTarget);
  for (const [uuid, target] of Object.entries(targets)) {
    if (unquote(target?.name) === name) {
      return { uuid, target };
    }
  }
  return null;
}

function findApplicationNativeTarget(xcodeProject, projectName) {
  const targets = stripComments(xcodeProject.hash.project.objects.PBXNativeTarget);
  for (const [uuid, target] of Object.entries(targets)) {
    if (unquote(target?.productType) === "com.apple.product-type.application") {
      return { uuid, target };
    }
  }
  return findNativeTargetByName(xcodeProject, projectName);
}

function findGroupByName(xcodeProject, name) {
  const groups = stripComments(xcodeProject.hash.project.objects.PBXGroup);
  for (const [uuid, group] of Object.entries(groups)) {
    if (unquote(group?.name) === name || unquote(group?.path) === name) {
      return { uuid, group };
    }
  }
  return null;
}

function getTargetSourcesBuildPhase(xcodeProject, target) {
  const sourcesSection = stripComments(xcodeProject.hash.project.objects.PBXSourcesBuildPhase);
  for (const phaseRef of target.buildPhases || []) {
    if (sourcesSection[phaseRef.value]) {
      return sourcesSection[phaseRef.value];
    }
  }
  return null;
}

function addSwiftSourceFileToTarget(xcodeProject, { target, group, filePath }) {
  const sourcesPhase = getTargetSourcesBuildPhase(xcodeProject, target);
  if (!sourcesPhase) {
    throw new Error(`Target "${unquote(target.name)}" is missing a PBXSourcesBuildPhase.`);
  }

  const objects = xcodeProject.hash.project.objects;
  const fileRefs = objects.PBXFileReference || (objects.PBXFileReference = {});
  const buildFiles = objects.PBXBuildFile || (objects.PBXBuildFile = {});
  const normalizedPath = filePath.replace(/\\/g, "/");
  const basename = path.posix.basename(normalizedPath);

  const alreadyCompiled = (sourcesPhase.files || []).some((entry) => {
    const buildFile = buildFiles[entry.value];
    const fileRef = buildFile ? fileRefs[buildFile.fileRef] : null;
    return fileRef && unquote(fileRef.path) === normalizedPath;
  });
  if (alreadyCompiled) {
    return false;
  }

  let fileRefUuid = null;
  for (const child of group.children || []) {
    const ref = fileRefs[child.value];
    if (ref && unquote(ref.path) === normalizedPath) {
      fileRefUuid = child.value;
      break;
    }
  }

  if (!fileRefUuid) {
    fileRefUuid = xcodeProject.generateUuid();
    fileRefs[fileRefUuid] = {
      isa: "PBXFileReference",
      fileEncoding: 4,
      lastKnownFileType: "sourcecode.swift",
      name: quotePbx(basename),
      path: quotePbx(normalizedPath),
      sourceTree: '"<group>"',
    };
    fileRefs[`${fileRefUuid}_comment`] = basename;
    group.children = group.children || [];
    group.children.push({
      value: fileRefUuid,
      comment: basename,
    });
  }

  const buildFileUuid = xcodeProject.generateUuid();
  buildFiles[buildFileUuid] = {
    isa: "PBXBuildFile",
    fileRef: fileRefUuid,
    fileRef_comment: basename,
  };
  buildFiles[`${buildFileUuid}_comment`] = `${basename} in Sources`;

  sourcesPhase.files = sourcesPhase.files || [];
  sourcesPhase.files.push({
    value: buildFileUuid,
    comment: `${basename} in Sources`,
  });
  return true;
}

function resolveGroupRelativePath(group, folderName, relativePath) {
  const groupPath = unquote(group.path);
  if (groupPath === folderName) {
    return relativePath;
  }
  return path.posix.join(folderName, relativePath);
}

function parseVersionTuple(value) {
  return String(value || "")
    .split(".")
    .map((part) => Number.parseInt(part, 10))
    .map((part) => (Number.isFinite(part) ? part : 0));
}

function compareVersions(left, right) {
  const a = parseVersionTuple(left);
  const b = parseVersionTuple(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] || 0) - (b[index] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function getTargetBuildConfigurations(xcodeProject, target) {
  const configLists = stripComments(xcodeProject.hash.project.objects.XCConfigurationList);
  const buildConfigs = stripComments(xcodeProject.hash.project.objects.XCBuildConfiguration);
  const list = configLists[target.buildConfigurationList];
  if (!list) return [];
  return (list.buildConfigurations || []).map((entry) => buildConfigs[entry.value]).filter(Boolean);
}

function syncWidgetDeploymentTarget(xcodeProject, { appTarget, widgetTarget }) {
  const appDeploymentTarget = getTargetBuildConfigurations(xcodeProject, appTarget)
    .map((config) => unquote(String(config.buildSettings?.IPHONEOS_DEPLOYMENT_TARGET ?? "")))
    .find((version) => version.length > 0);
  const desired =
    appDeploymentTarget && compareVersions(appDeploymentTarget, MIN_WIDGET_DEPLOYMENT_TARGET) >= 0
      ? appDeploymentTarget
      : MIN_WIDGET_DEPLOYMENT_TARGET;

  for (const config of getTargetBuildConfigurations(xcodeProject, widgetTarget)) {
    config.buildSettings = config.buildSettings || {};
    const current = unquote(String(config.buildSettings.IPHONEOS_DEPLOYMENT_TARGET ?? ""));
    if (!current || compareVersions(current, desired) < 0) {
      config.buildSettings.IPHONEOS_DEPLOYMENT_TARGET = desired;
    }
  }
}

function wireXcodeProjectSources(
  xcodeProject,
  { projectName, widgetTargetName = WIDGET_TARGET_NAME },
) {
  const widgetTargetEntry = findNativeTargetByName(xcodeProject, widgetTargetName);
  if (!widgetTargetEntry) {
    throw new Error(
      `withHomeWidgetsAndIntents: target "${widgetTargetName}" not found. ` +
        "Register withHomeWidgetsAndIntents before expo-widgets so its xcodeproj mod runs after target creation.",
    );
  }
  const widgetGroupEntry = findGroupByName(xcodeProject, widgetTargetName);
  if (!widgetGroupEntry) {
    throw new Error(`withHomeWidgetsAndIntents: PBXGroup "${widgetTargetName}" not found.`);
  }

  const appTargetEntry = findApplicationNativeTarget(xcodeProject, projectName);
  if (!appTargetEntry) {
    throw new Error(`withHomeWidgetsAndIntents: application target "${projectName}" not found.`);
  }
  const appGroupEntry = findGroupByName(xcodeProject, projectName);
  if (!appGroupEntry) {
    throw new Error(`withHomeWidgetsAndIntents: PBXGroup "${projectName}" not found.`);
  }

  for (const relativePath of [...WIDGET_SWIFT_FILES, ...SHARED_INTENT_FILES]) {
    const filePath = resolveGroupRelativePath(
      widgetGroupEntry.group,
      widgetTargetName,
      relativePath,
    );
    addSwiftSourceFileToTarget(xcodeProject, {
      target: widgetTargetEntry.target,
      group: widgetGroupEntry.group,
      filePath,
    });
  }

  const appIntentFiles = [
    ...SHARED_INTENT_FILES,
    path.posix.join("CoCodeIntents", APP_BRIDGE_FILE),
  ];
  for (const relativePath of appIntentFiles) {
    const filePath = resolveGroupRelativePath(appGroupEntry.group, projectName, relativePath);
    addSwiftSourceFileToTarget(xcodeProject, {
      target: appTargetEntry.target,
      group: appGroupEntry.group,
      filePath,
    });
  }

  syncWidgetDeploymentTarget(xcodeProject, {
    appTarget: appTargetEntry.target,
    widgetTarget: widgetTargetEntry.target,
  });
}

function withHomeWidgetsAndIntents(config, props = {}) {
  const groupIdentifier =
    props.groupIdentifier ||
    (config.ios?.bundleIdentifier ? `group.${config.ios.bundleIdentifier}` : null);
  const urlScheme = props.urlScheme || (typeof config.scheme === "string" ? config.scheme : null);

  if (!groupIdentifier) {
    throw new Error(
      "withHomeWidgetsAndIntents requires `groupIdentifier` or `config.ios.bundleIdentifier`.",
    );
  }
  if (!urlScheme) {
    throw new Error("withHomeWidgetsAndIntents requires `urlScheme` or `config.scheme`.");
  }

  config = withInfoPlist(config, (cfg) => {
    cfg.modResults.COCODE_APP_GROUP = groupIdentifier;
    cfg.modResults.COCODE_URL_SCHEME = urlScheme;
    return cfg;
  });

  config = withAppDelegate(config, (cfg) => {
    if (cfg.modResults.language === "swift") {
      cfg.modResults.contents = patchAppDelegateSwift(cfg.modResults.contents);
    }
    return cfg;
  });

  config = withDangerousMod(config, [
    "ios",
    (cfg) => {
      installHomeWidgetsAndIntentsFiles({
        platformProjectRoot: cfg.modRequest.platformProjectRoot,
        projectName: cfg.modRequest.projectName,
        groupIdentifier,
        urlScheme,
      });
      return cfg;
    },
  ]);

  config = withXcodeProject(config, (cfg) => {
    wireXcodeProjectSources(cfg.modResults, {
      projectName: cfg.modRequest.projectName,
    });
    return cfg;
  });

  return config;
}

withHomeWidgetsAndIntents.WIDGET_TARGET_NAME = WIDGET_TARGET_NAME;
withHomeWidgetsAndIntents.WIDGET_SWIFT_FILES = WIDGET_SWIFT_FILES;
withHomeWidgetsAndIntents.SHARED_INTENT_FILES = SHARED_INTENT_FILES;
withHomeWidgetsAndIntents.APP_BRIDGE_FILE = APP_BRIDGE_FILE;
withHomeWidgetsAndIntents.upsertInfoPlistString = upsertInfoPlistString;
withHomeWidgetsAndIntents.patchWidgetBundleSwift = patchWidgetBundleSwift;
withHomeWidgetsAndIntents.patchAppDelegateSwift = patchAppDelegateSwift;
withHomeWidgetsAndIntents.installHomeWidgetsAndIntentsFiles = installHomeWidgetsAndIntentsFiles;
withHomeWidgetsAndIntents.wireXcodeProjectSources = wireXcodeProjectSources;

module.exports = withHomeWidgetsAndIntents;
