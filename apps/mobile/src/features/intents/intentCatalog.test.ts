import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { buildIntentCatalog } from "./intentCatalog";

const environmentId = EnvironmentId.make("env-1");

describe("buildIntentCatalog", () => {
  it("[control:v17-expo-intents-catalog] offers only unarchived projects to Start Chat", () => {
    const catalog = buildIntentCatalog(
      {
        labels: new Map([[environmentId, "Laptop"]]),
        threads: [],
        projects: [
          { environmentId, id: "active", title: "Active", archivedAt: null },
          { environmentId, id: "archived", title: "Archived", archivedAt: "2026-01-01T00:00:00Z" },
          { environmentId, id: "legacy", title: "Legacy" },
        ],
        scheduledTasks: [],
      },
      new Date("2026-01-02T00:00:00Z"),
    );

    expect(catalog.projects.map((project) => project.projectId)).toEqual(["active", "legacy"]);
  });

  it("drops scheduled tasks for environments not in the catalog labels map", () => {
    const unknownEnvironmentId = EnvironmentId.make("env-missing");
    const catalog = buildIntentCatalog(
      {
        labels: new Map([[environmentId, "Mac"]]),
        threads: [],
        projects: [],
        scheduledTasks: [
          { environmentId, id: "task-1", title: "Morning brief" },
          { environmentId: unknownEnvironmentId, id: "task-2", title: "Orphan task" },
        ],
      },
      new Date("2026-01-02T00:00:00Z"),
    );

    expect(catalog.scheduledTasks).toEqual([
      {
        environmentId,
        taskId: "task-1",
        title: "Morning brief",
        environmentLabel: "Mac",
      },
    ]);
  });
});
