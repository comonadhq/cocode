import { expect, it } from "vite-plus/test";

import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { mergeThreadHeaderMenu } from "./threadHeaderMenus";

const noop = () => undefined;

it("groups activity items in an inline section above Git controls and falls back without Git", () => {
  const activityMenu: AppBarMenu = {
    title: "More actions",
    icon: "ellipsis",
    items: [
      { id: "thread-agents", title: "Agents", icon: "person.2", onPress: noop },
      { id: "thread-attachments", title: "Attachments", icon: "paperclip", onPress: noop },
    ],
  };
  const gitMenu: AppBarMenu = {
    title: "Git controls",
    icon: "ellipsis",
    items: [{ id: "pull", title: "Pull", onPress: noop }],
  };

  expect(mergeThreadHeaderMenu(gitMenu, activityMenu)).toEqual({
    ...gitMenu,
    items: [{ id: "thread-activity", inline: true, items: activityMenu.items }, ...gitMenu.items],
  });
  expect(mergeThreadHeaderMenu(null, activityMenu)).toEqual(activityMenu);
  expect(mergeThreadHeaderMenu(gitMenu, null)).toEqual(gitMenu);
});
