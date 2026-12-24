import type { Screen } from "e2e";

/**
 * Opens Add project from the sidebar. Its list follows the connection, but the command of the same
 * name in the command palette opens Settings while the app has no connection.
 */
export async function openAddProject(screen: Screen) {
  await screen.getByRole("combobox", "Projects").tap();
  await screen.getByRole("option", "Add project").tap();
}
