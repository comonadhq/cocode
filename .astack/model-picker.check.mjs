import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";

const picker = NodeFS.readFileSync(
  new URL("../apps/mobile/src/features/threads/ThreadSettingsSheet.tsx", import.meta.url),
  "utf8",
);
const between = (start, end) => {
  const from = picker.indexOf(start);
  NodeAssert.notEqual(from, -1, `${start} is missing`);
  return picker.slice(from, picker.indexOf(end, from));
};

const pinnedPanel = between("{pinsOptions ? (\n          <ScrollView", "</ScrollView>");
const optionsItem = between("function ThreadSettingsOptionsItem(", "\n}\n");
NodeAssert.ok(
  pinnedPanel.includes("maxHeight: height / 2") &&
    pinnedPanel.includes("{options}") &&
    picker.split("{options}").length === 2 &&
    !optionsItem.includes("<SharedContextThreadSection"),
  "[control:picker-list-keeps-half] the pinned options scroll inside half of the picker column and hold no shared context section",
);

export const pinnedPanelIsCapped = true;
console.log(JSON.stringify({ pinnedPanelIsCapped }));
