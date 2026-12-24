import type { Browser } from "@e2e-dev/web";
import type { Screen } from "e2e";

/** Opens a project file. The picker ignores a click while its search is pending. */
export async function openProjectFile(browser: Browser, screen: Screen, name: string) {
  await browser.keyboard.press("ControlOrMeta+p");
  const search = screen.getByPlaceholder("Search files…");
  const readme = screen.getByRole("option", /^README\.md/);
  // A picker that opens again soon still holds its last search.
  await search.fill("");
  await readme.waitFor();
  await search.fill(name);
  await readme.waitFor({ state: "detached" });
  await screen.getByRole("option", name, { exact: false }).tap();
}
