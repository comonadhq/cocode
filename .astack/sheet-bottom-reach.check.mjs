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
  ["threads/McpSignInSheet.tsx", "function McpSignInSheet(", "ScrollView"],
];
for (const [path, after, tag] of keyboardSurfaces) {
  NodeAssert.match(
    openingTag(read(`features/${path}`), after, tag),
    /\n\s+automaticallyAdjustKeyboardInsets\n/,
    `[control:keyboard-inset-reach] ${path} adjusts its scroll insets for the keyboard`,
  );
}

const reviewCommentSheetTag = openingTag(
  read("features/review/ReviewCommentComposerSheet.tsx"),
  "function ReviewCommentComposerSheet(",
  "FitSheet",
);
const androidFitSheet = read("components/ui/FitSheet.android.tsx");
const pinnedFooterIndex = androidFitSheet.indexOf("{pinnedFooter}");
const androidScrollViewIndex = androidFitSheet.indexOf("<ScrollView");
NodeAssert.ok(
  /\n\s+avoidsKeyboard\n/.test(reviewCommentSheetTag) &&
    /\n\s+stickyFooter\n/.test(reviewCommentSheetTag) &&
    pinnedFooterIndex !== -1 &&
    androidScrollViewIndex !== -1 &&
    pinnedFooterIndex < androidScrollViewIndex,
  "[control:s5-ios-comment-sheet] ReviewCommentComposerSheet uses FitSheet with avoidsKeyboard + stickyFooter and FitSheet.android pins stickyFooter outside ScrollView",
);

export const sheetRootPinned = true;
console.log(JSON.stringify({ sheetRootPinned, keyboardSurfaces: keyboardSurfaces.length }));
