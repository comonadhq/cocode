import * as AzureDevOpsDriver from "@cocode/source-control-azure-devops/server/driver";
import * as BitbucketDriver from "@cocode/source-control-bitbucket/server/driver";
import * as CursorOriginDriver from "@cocode/source-control-cursor-origin/server/driver";
import { builtInSourceControlDefinitions } from "@cocode/source-control-definitions/registry";
import * as ForgejoDriver from "@cocode/source-control-forgejo/server/driver";
import * as GitCafeDriver from "@cocode/source-control-gitcafe/server/driver";
import * as GitHubDriver from "@cocode/source-control-github/server/driver";
import * as GitLabDriver from "@cocode/source-control-gitlab/server/driver";

/** In the shared registry's order, which is the order hosts are listed and probed in. */
export const BUILT_IN_SOURCE_CONTROL_DRIVER_LIST = [
  GitHubDriver.driver,
  CursorOriginDriver.driver,
  GitLabDriver.driver,
  GitCafeDriver.driver,
  ForgejoDriver.driver,
  BitbucketDriver.driver,
  AzureDevOpsDriver.driver,
] as const;

export const sourceControlDefinitions = builtInSourceControlDefinitions;
