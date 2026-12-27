import { expect, it } from "vite-plus/test";

import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { threadActivityItems, threadHeaderMenus } from "./threadHeaderMenus";

const noop = () => undefined;

it("groups activity items in an inline section above Git controls and falls back without Git", () => {
  const activityMenu: AppBarMenu = {
    title: "More actions",
    icon: "ellipsis",
    items: threadActivityItems({
      agents: { title: "Agents", onPress: noop },
      attachments: { title: "Attachments", onPress: noop },
    }),
  };
  const gitMenu: AppBarMenu = {
    title: "Git controls",
    icon: "ellipsis",
    items: [{ id: "pull", title: "Pull", onPress: noop }],
  };

  const titleItems = [{ id: "pin", title: "Pin", onPress: noop }];
  expect(activityMenu.items.map((item) => item.id)).toEqual([
    "thread-agents",
    "thread-attachments",
  ]);
  for (const git of [gitMenu, null]) {
    const menus = threadHeaderMenus(titleItems, git, activityMenu);
    expect(menus.titleMenu.map((item) => item.id)).toEqual(["pin"]);
    expect(menus.menus[0]).toEqual(
      git
        ? {
            ...gitMenu,
            items: [
              { id: "thread-activity", inline: true, items: activityMenu.items },
              ...gitMenu.items,
            ],
          }
        : activityMenu,
    );
  }
  expect(threadHeaderMenus(titleItems, gitMenu, null).menus[0]).toEqual(gitMenu);
});
