import { ThreadId } from "@cocode/contracts";
import { assert, it } from "vite-plus/test";
import { newGroupFor } from "./threadGroups.ts";

it.each(["ပါ", "👩‍💻", "🇬🇧", "é"])(
  "keeps the last character whole when the name ends in %s",
  (ending) => {
    const group = newGroupFor({
      title: `${"a".repeat(79)}${ending}`,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: ThreadId.make("thread-1"),
      },
    });
    assert.equal(group?.name, "a".repeat(79));
  },
);
