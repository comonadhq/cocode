import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  type ServerSettings,
} from "@cocode/contracts";
import { resolveProjectSettings } from "@cocode/shared/projectSettings";
import { expect, it } from "vite-plus/test";

import { settingInheritanceLayers } from "./SettingInheritance";

it("shows the template switch independently of the project writing style", () => {
  const projectId = ProjectId.make("project");
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    projectSettingsOverrides: {
      [projectId]: {
        sourceControlWritingStyle: {
          ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle,
          followChangeRequestTemplates: false,
        },
      },
    },
  } satisfies ServerSettings;
  const target = {
    environmentId: EnvironmentId.make("env"),
    label: "Environment",
    projectId,
    ...resolveProjectSettings(settings, projectId),
  };
  const layers = (section: "templates" | "instructions") =>
    settingInheritanceLayers(target, settings, "sourceControlWritingStyle", undefined, section).map(
      ({ key, value, effective }) => [key, value, effective],
    );
  expect(layers("templates")).toEqual([
    ["project", "Off", true],
    ["environment", "Inherits", false],
    ["built-in", "On", false],
  ]);
  expect(layers("instructions")).toEqual([
    ["project", "Inherits", false],
    ["environment", "Inherits", false],
    ["built-in", "Repository conventions", true],
  ]);
});
