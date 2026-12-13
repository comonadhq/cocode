import { EnvironmentId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";

import { projectFaviconCache } from "./projectFaviconCache";

it("[control:sync-fix-51769] persists new icons after another tab deletes the cache and after a silent close", async () => {
  using open = vi.spyOn(indexedDB, "open");
  const environmentId = EnvironmentId.make("test");
  const icon = document.createElement("canvas").toDataURL();
  const save = async (cwd: string) => {
    const url = await projectFaviconCache.resolve(
      { environmentId, cwd },
      icon,
      new AbortController().signal,
    );
    await projectFaviconCache.flush();
    expect(url).toBe(icon);
    const result = open.mock.results.at(-1);
    if (result?.type !== "return") throw new Error("Cache did not open");
    const db = result.value.result;
    const entries = await new Promise<unknown[]>((resolve, reject) => {
      const request = db.transaction("images").objectStore("images").getAll();
      request.addEventListener("success", () => resolve(request.result));
      request.addEventListener("error", () => reject(request.error));
    });
    expect(entries).toContainEqual(expect.objectContaining({ cwd, dataUrl: url }));
    return db;
  };
  const db = await save("/first");
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(db.name);
    request.addEventListener("blocked", () => reject(new Error("The cache blocked deletion")));
    request.addEventListener("error", () => reject(request.error));
    request.addEventListener("success", () => resolve());
  });
  (await save("/after-deletion")).close();
  await save("/after-close");
  await projectFaviconCache.clearEnvironment(environmentId);
});
