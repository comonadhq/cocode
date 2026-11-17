import { expect } from "e2e";

import { test, WEB } from "./cocode.ts";

test("An invalid host filter keeps the Issues page open", WEB, async ({ cocode, app, browser }) => {
  await cocode.project("demo");
  await cocode.open("/issues?host=true");

  await app.screenshot("issues-invalid-host");
  await expect(browser.locator("h1")).toHaveText("Issues");
});
