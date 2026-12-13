import { EnvironmentId } from "@cocode/contracts";
import { Link } from "@tanstack/react-router";
import { FolderOpenIcon, FolderPlusIcon, LayersIcon } from "lucide-react";

import { openCommandPalette } from "../../commandPaletteBus";
import { PageEmptyState } from "../PageEmptyState";
import { Button } from "../ui/button";
import { ProjectActionsSettings } from "./ProjectActionsSettings";
import { ProjectSettingsPanel } from "./ProjectSettingsPanel";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import {
  ALL_ENVIRONMENTS_VALUE,
  projectScopeMenuGroups,
  selectEnvironmentAxis,
} from "./settingsScopeAxis";

export function ProjectsSettings() {
  const { search: value, scope, selectScope, groups, environment } = useSettingsScope();
  const importTitle = "Import projects and their threads";
  const importRow = environment ? (
    <SettingsRow
      title={importTitle}
      description={environment.label}
      control={
        <Button
          size="sm"
          variant="outline"
          render={<Link to="/welcome" hash={`projects:${environment.environmentId}`} />}
        >
          Open
        </Button>
      }
    />
  ) : null;
  const unavailable =
    scope.kind === "unavailable" ? (
      <SettingsPageContainer>
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{scope.message}</p>
          {value.machine || value.checkout ? (
            <Button
              variant="outline"
              size="xs"
              onClick={() => selectScope(selectEnvironmentAxis(value, ALL_ENVIRONMENTS_VALUE))}
            >
              <LayersIcon />
              Show all environments
            </Button>
          ) : null}
        </div>
      </SettingsPageContainer>
    ) : null;
  // Keep the panel mounted so it can follow members when regrouping changes the project key.
  const projectScope =
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    (scope.kind === "unavailable" &&
      (scope.reason === "project-missing" || scope.reason === "checkout-missing"));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {importRow && ((value.project && projectScope) || unavailable) ? (
        <div className="shrink-0 border-b border-border/60 px-6 py-3">{importRow}</div>
      ) : null}
      {value.project && projectScope ? (
        <ProjectSettingsPanel
          projectKey={value.project}
          environmentId={value.machine ? EnvironmentId.make(value.machine) : null}
          checkoutKey={value.checkout ?? null}
          unavailable={unavailable}
        />
      ) : unavailable ? (
        unavailable
      ) : (
        <SettingsPageContainer className="min-h-full">
          <div className="flex flex-1 flex-col justify-center gap-4">
            <PageEmptyState
              icon={<FolderOpenIcon />}
              title="Choose a project"
              description="Choose a project to manage its name, icon, checkouts and actions."
            >
              <Button
                size="sm"
                variant="outline"
                onClick={() => openCommandPalette({ open: "add-project" })}
              >
                <FolderPlusIcon />
                Add project
              </Button>
            </PageEmptyState>
            {importRow ? (
              <SettingsSection title={importTitle} hideTitle>
                {importRow}
              </SettingsSection>
            ) : null}
            {projectScopeMenuGroups(groups, value).length > 0 ? (
              <SettingsSection title="Your projects" variant="plain">
                <SettingsScopeNotice inline target="project" />
              </SettingsSection>
            ) : null}
            <ProjectActionsSettings />
          </div>
        </SettingsPageContainer>
      )}
    </div>
  );
}
