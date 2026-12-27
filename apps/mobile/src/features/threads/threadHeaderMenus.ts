import type { AppBarMenu } from "../../components/ui/AppBar.types";

/** Places thread activity items in an inline top section above Git controls. */
export function mergeThreadHeaderMenu(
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
