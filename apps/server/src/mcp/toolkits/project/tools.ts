import { McpAttachmentInput } from "../attachment/input.ts";
import {
  GitRefName,
  NonBlankString,
  NonNegativeInt,
  TrimmedNonEmptyString,
  ThreadId,
  RunId,
  ProjectId,
} from "@cocode/contracts/baseSchemas";
import { ModelSelection } from "@cocode/contracts/modelSelection";
import {
  OrchestrationV2DelegatedFrom,
  OrchestrationV2WorkflowOrigin,
  OrchestrationV2RunStatus,
} from "@cocode/contracts/orchestrationV2";
import {
  OrchestratorMcpClientRequestId,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpModelSelection,
  OrchestratorMcpFailure,
  clampedPositiveInt,
  OrchestratorMcpThreadImportInput,
  OrchestratorMcpThreadImportResult,
} from "@cocode/contracts/orchestratorMcp";
import {
  PROJECT_TRACKED_FOLDERS_MAX,
  Project,
  ProjectCreatePayload,
  ProjectUpdatePayload,
} from "@cocode/contracts/project";
import { RepositoryIdentity } from "@cocode/contracts/environment";
import { RuntimeMode, ProviderInteractionMode } from "@cocode/contracts/providerPolicy";
import {
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
} from "@cocode/contracts/sourceControl";
import * as FileSystem from "effect/FileSystem";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ServerConfig from "../../../config.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ThreadImportService from "../../../orchestration-v2/ThreadImportService.ts";
import * as HandoffImport from "../../../peer/handoff/HandoffImport.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProjectCloneTracker from "../../../project/ProjectCloneTracker.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as CoCodeProjectFileLoader from "../../../project/CoCodeProjectFileLoader.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SourceControlRepositoryService from "../../../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as LaunchNotices from "../../LaunchNotices.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { LocalSharedHistoryOutcome } from "../localSharedHistory.ts";

const shared = {
  success: Project,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    ServerSettings.ServerSettingsService,
    SecureRandom.SecureRandom,
  ],
};
/**
 * A listed project. Clients outside a thread get every `Project` field. An agent's rows only
 * identify the project; `cocode_project_read` returns the rest.
 */
const ProjectListRow = Schema.Struct({
  ...Project.fields,
  repositoryIdentity: Schema.optional(
    Schema.NullOr(RepositoryIdentity.mapFields(Struct.mapPick(["locator"], Schema.optional))),
  ),
  ...Struct.map(
    Struct.pick(Project.fields, [
      "defaultModelSelection",
      "scripts",
      "createdAt",
      "updatedAt",
      "deletedAt",
    ]),
    Schema.optional,
  ),
});
export type ProjectListRow = typeof ProjectListRow.Type;
const ProjectListTool = Tool.make("cocode_project_list", {
  ...shared,
  description: "List projects. Pages can shift.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    cursor: Schema.optional(NonNegativeInt),
    limit: Schema.optional(clampedPositiveInt(100)),
  }),
  success: Schema.Struct({
    projects: Schema.Array(ProjectListRow),
    nextCursor: Schema.NullOr(NonNegativeInt),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const ProjectReadTool = Tool.make("cocode_project_read", {
  ...shared,
  description: "Read one project: workspace and saved scripts.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: ProjectId,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const ProjectCreateTool = Tool.make("cocode_project_create", {
  ...shared,
  description:
    "Register a folder (`createWorkspaceRootIfMissing` creates it), not a registered one. No `workspaceRoot`: pass only `title`; makes a git repo with README (`commitError`: project still exists); set scripts after with `cocode_project_update`. Always set `defaultModelSelection` that way.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...ProjectCreatePayload.fields,
    workspaceRoot: Schema.optional(ProjectCreatePayload.fields.workspaceRoot),
    defaultModelSelection: Schema.optional(Schema.NullOr(OrchestratorMcpModelSelection)),
  }),
  success: Schema.Struct({ ...Project.fields, commitError: Schema.optional(Schema.String) }),
  dependencies: [...shared.dependencies, ManagedProjectFolders.ManagedProjectFolders],
}).annotate(Tool.Destructive, true);
const ProjectUpdateTool = Tool.make("cocode_project_update", {
  ...shared,
  description: "Update one project's settings. Omitted fields are unchanged.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: ProjectId,
    ...ProjectUpdatePayload.fields,
    defaultModelSelection: Schema.optional(Schema.NullOr(OrchestratorMcpModelSelection)),
  }),
}).annotate(Tool.Destructive, true);
const ProjectDeleteTool = Tool.make("cocode_project_delete", {
  ...shared,
  description: "Delete one project. Nonempty needs `force: true`. Folder on disk stays.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: ProjectId,
    force: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({ ...Project.fields, sharedHistory: LocalSharedHistoryOutcome }),
  dependencies: [
    ...shared.dependencies,
    ProjectCloneTracker.ProjectCloneTracker,
    ManagedProjectFolders.ManagedProjectFolders,
  ],
}).annotate(Tool.Destructive, true);
const ProjectCloneTool = Tool.make("cocode_project_clone", {
  ...shared,
  description:
    "Clone a repository (`destinationPath` new or empty). Register after with `cocode_project_create`, with the same `environmentId`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...SourceControlCloneRepositoryInput.fields,
  }),
  success: SourceControlCloneRepositoryResult,
  dependencies: [
    ...shared.dependencies,
    SourceControlRepositoryService.SourceControlRepositoryService,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);
const ThreadLaunchWorkspaceStrategy = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("root"),
    branch: Schema.optional(GitRefName),
  }),
  Schema.Struct({
    type: Schema.Literal("existing_worktree"),
    worktreePath: TrimmedNonEmptyString,
    branch: Schema.optional(GitRefName),
  }),
  Schema.Struct({
    type: Schema.Literal("worktree"),
    baseRef: Schema.optional(GitRefName),
    branch: Schema.optional(GitRefName),
    startFromOrigin: Schema.optional(Schema.Boolean),
    repositories: Schema.optional(
      Schema.Array(Schema.Struct({ path: NonBlankString }))
        .check(Schema.isMaxLength(PROJECT_TRACKED_FOLDERS_MAX))
        .annotate({
          description: "Tracked Git folders to give a worktree. Default: all, or none above 8.",
        }),
    ),
  }),
]);
const ThreadLaunchTool = Tool.make("cocode_thread_launch", {
  ...shared,
  description:
    "Top-level thread. Task in `message`. Inherits project, model, modes (cannot exceed yours). Outside a thread: `projectId` or `scratch`. Reuse `clientRequestId` to retry or check via `cocode_thread_list`. Follow: `cocode_thread_read`/`cocode_thread_wait`. Cite `link`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: Schema.optional(ProjectId),
    scratch: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "No project: a new Scratch folder. Not with `projectId` or `workspaceStrategy`.",
      }),
    ),
    reviewPullRequest: Schema.optional(
      Schema.String.annotate({
        description: "Dedicated review thread's PR URL; it settles on merge.",
      }),
    ),
    title: TrimmedNonEmptyString,
    generateTitle: Schema.optional(Schema.Boolean),
    modelSelection: Schema.optional(OrchestratorMcpModelSelection),
    runtimeMode: Schema.optional(RuntimeMode),
    interactionMode: Schema.optional(ProviderInteractionMode),
    workspaceStrategy: Schema.optional(
      ThreadLaunchWorkspaceStrategy.annotate({
        description:
          "'worktree': new checkout from `baseRef`. Honor a requested base. Otherwise, independent work uses the default branch as `remote/branch` (e.g. `origin/main`) with `startFromOrigin: true`; with no remote, use the local default branch. Required unpublished commits and dependent or stacked work use their local base with `startFromOrigin: false`. 'existing_worktree': bind `worktreePath`, a project worktree. 'root': use the project checkout. Outside a thread, omission follows the selected project's workspace default. Inside a thread, omission uses the project checkout. Uncommitted edits stay in their original checkout.",
      }),
    ),
    message: Schema.optional(
      Schema.String.check(Schema.isMaxLength(120000)).annotate({
        description: "First prompt. Omit it and `attachments` for idle.",
      }),
    ),
    attachments: Schema.optional(
      Schema.Array(McpAttachmentInput).check(Schema.isMaxLength(8)).annotate({
        description: "Fresh cocode_attachment_prepare_upload ids, not sent ones.",
      }),
    ),
    outputSchema: Schema.optional(
      Schema.Record(Schema.String, Schema.Json).annotate({
        description: "As in `cocode_thread_send`. Needs `message`.",
      }),
    ),
    clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
    notifyOnCompletion: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "Request one best-effort wake after the first run and its delegated work finish. This can start another turn.",
      }),
    ),
    /** Set by a linked environment launching its agent's delegated task here; ignored otherwise. */
    // A launch is a task of its parent. Only a captain's takeover has a claim.
    delegatedFrom: Schema.optional(
      OrchestrationV2DelegatedFrom.mapFields(Struct.omit(["claimId"])),
    ).annotateKey({ linkOnly: true }),
    /** Set by a linked environment whose workflow run this thread is a step of; ignored otherwise. */
    workflowRun: Schema.optional(OrchestrationV2WorkflowOrigin).annotateKey({ linkOnly: true }),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    link: Schema.optional(Schema.String),
    projectId: ProjectId,
    modelSelection: ModelSelection,
    runId: Schema.NullOr(RunId),
    status: Schema.NullOr(OrchestrationV2RunStatus),
    next: Schema.optional(Schema.String),
  }),
  dependencies: [
    ...shared.dependencies,
    ThreadLaunchService.ThreadLaunchService,
    LaunchNotices.LaunchNotices,
    ManagedProjectFolders.ManagedProjectFolders,
    CoCodeProjectFileLoader.CoCodeProjectFileLoader,
    GitVcsDriver.GitVcsDriver,
    FileSystem.FileSystem,
    ServerConfig.ServerConfig,
    ServerSettings.ServerSettingsService,
    ProviderRegistry.ProviderRegistry,
    DocumentText.DocumentText,
    Digest.Digest,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const ThreadImportTool = Tool.make("cocode_thread_import", {
  ...shared,
  description:
    "Create a thread here that continues a conversation handed off from another CoCode environment. `messages` become its history; `continuationPrompt` starts its first run. A retry with the same `source` returns the same thread.",
  parameters: OrchestratorMcpThreadImportInput,
  success: OrchestratorMcpThreadImportResult,
  dependencies: [
    ...shared.dependencies,
    ThreadImportService.ThreadImportService,
    ProviderRegistry.ProviderRegistry,
    HandoffImport.HandoffImport,
    ManagedProjectFolders.ManagedProjectFolders,
    GitVcsDriver.GitVcsDriver,
    FileSystem.FileSystem,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  // A linked environment's handoff calls this; nothing else is offered it.
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.linkedCallersOnly);

export const ProjectToolkit = Toolkit.make(
  ThreadLaunchTool,
  ThreadImportTool,
  ProjectListTool,
  ProjectReadTool,
  ProjectCreateTool,
  ProjectUpdateTool,
  ProjectDeleteTool,
  ProjectCloneTool,
);
