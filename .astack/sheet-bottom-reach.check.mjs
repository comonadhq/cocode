import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const root = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const mobile = NodePath.join(root, "apps/mobile/src");
const read = (path) => NodeFS.readFileSync(NodePath.join(mobile, path), "utf8");

const openingTag = (source, after, tag) => {
  const anchor = source.indexOf(after);
  NodeAssert.notEqual(anchor, -1, `${after} is missing`);
  const start = source.indexOf(`<${tag}`, anchor);
  NodeAssert.notEqual(start, -1, `<${tag}> after ${after} is missing`);
  const end = source.indexOf(">\n", start);
  NodeAssert.notEqual(end, -1, `<${tag}> after ${after} has no end`);
  return source.slice(start, end + 1);
};

const sheet = read("components/ui/Sheet.tsx");
const sheetRoot = openingTag(sheet, "<FormSheet", "View");
NodeAssert.ok(
  /className="absolute inset-0[ "]/.test(sheetRoot) && !/\bflex-1\b/.test(sheetRoot),
  "[control:sheet-root-pinned] the Sheet root pins to the FormSheet host edges",
);

const keyboardSurfaces = [
  ["threads/LinkRequestCard.tsx", "function LinkRequestSheet(", "ScrollView"],
  [
    "settings/SettingsServerControlsRouteScreen.tsx",
    "function ServerSettingsDetail(",
    "ScrollView",
  ],
  [
    "settings/SettingsProviderAccountsRouteScreen.tsx",
    "function SettingsProviderAccountsRouteScreen(",
    "ScreenScrollView",
  ],
  ["projects/AddProjectScreen.tsx", "function AddProjectShell(", "ScrollView"],
];
for (const [path, after, tag] of keyboardSurfaces) {
  NodeAssert.match(
    openingTag(read(`features/${path}`), after, tag),
    /\n\s+automaticallyAdjustKeyboardInsets\n/,
    `[control:keyboard-inset-reach] ${path} adjusts its scroll insets for the keyboard`,
  );
}

console.log(JSON.stringify({ sheetRootPinned: true, keyboardSurfaces: keyboardSurfaces.length }));
