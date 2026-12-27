import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";

/** Places thread activity items in an inline top section above Git controls. */
function mergeThreadHeaderMenu(
  gitMenu: AppBarMenu | null | undefined,
  activityMenu: AppBarMenu | null | undefined,
): AppBarMenu | null | undefined {
  if (gitMenu && activityMenu) {
    return {
      ...gitMenu,
      items: [{ id: "thread-activity", inline: true, items: activityMenu.items }, ...gitMenu.items],
    };
  }
  return gitMenu ?? activityMenu;
}

type ActivityAction = { readonly title: string; readonly onPress: () => void };

export function threadActivityItems(actions: {
  readonly agents: ActivityAction | null;
  readonly attachments: ActivityAction | null;
}) {
  const items: AppBarMenuItem[] = [];
  if (actions.agents) items.push({ id: "thread-agents", icon: "person.2", ...actions.agents });
  if (actions.attachments)
    items.push({ id: "thread-attachments", icon: "paperclip", ...actions.attachments });
  return items;
}

export function threadHeaderMenus(
  titleMenu: readonly AppBarMenuItem[],
  gitMenu: AppBarMenu | null | undefined,
  activityMenu: AppBarMenu | null | undefined,
  terminalMenu?: AppBarMenu | null,
) {
  const threadMenu = mergeThreadHeaderMenu(gitMenu, activityMenu);
  return {
    titleMenu,
    menus: [threadMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu != null),
  };
}
