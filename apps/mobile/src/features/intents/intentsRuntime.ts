import { managedRuntimeModeDenial } from "@cocode/client-runtime/contract-labels";
import { errorDisplayMessage } from "@cocode/client-runtime/errors";
import { deriveThreadTitleSeed } from "@cocode/client-runtime/operations";
import { resolveComposerDispatchMode } from "@cocode/client-runtime/state/composer-dispatch";
import { isScratchProject } from "@cocode/client-runtime/state/projects";
import { runAtomCommand, squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import { threadRuntimeIsActive } from "@cocode/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  clampManagedRuntimeMode,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EnvironmentId,
  MessageId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@cocode/contracts";
import { resolveProjectSettings } from "@cocode/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@cocode/shared/usageLimits";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { getMessages, msg } from "gt-react-native";
import { Platform } from "react-native";

import {
  addIntentRequestListener,
  respondToIntent,
  setIntentCatalog,
} from "../../../modules/cocode-home-widgets";
import type { MessageResolver } from "../../i18n/messages";
import { DEFAULT_FOLLOW_UP_BEHAVIOR } from "../../lib/followUpBehavior";
import {
  buildModelOptions,
  describeUnavailableModelSelection,
  isModelSelectionUnavailable,
  resolveDefaultableModelSelection,
  resolveNewTaskModelSelection,
  resolveThreadModelSelection,
  serverConfigForCwd,
} from "../../lib/modelOptions";
import { buildProjectThreadStartTurnInput } from "../../lib/projectThreadStartTurn";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { environmentPresentations } from "../../state/presentation";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import {
  environmentThreadShells,
  startOpeningEnvironmentThread,
  threadEnvironment,
} from "../../state/threads";
import { vcsEnvironment } from "../../state/vcs";
import { buildIntentCatalog, type IntentCatalogSource } from "./intentCatalog";

const CATALOG_PUBLISH_DELAY_MS = 1_000;

interface ThreadRef {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

const catalogSourceAtom = Atom.make((get): IntentCatalogSource => {
  const labels = new Map<EnvironmentId, string>();
  const scheduledTasks: Array<IntentCatalogSource["scheduledTasks"][number]> = [];
  for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
    labels.set(environmentId, presentation.entry.target.label);
    if (presentation.connection.phase !== "connected") continue;
    const tasks = get(serverEnvironment.scheduledTasksLive({ environmentId, input: {} }));
    if (!AsyncResult.isSuccess(tasks)) continue;
    for (const task of tasks.value.tasks) {
      scheduledTasks.push({ environmentId, id: task.id, title: task.title });
    }
  }
  return {
    labels,
    threads: get(environmentThreadShells.threadShellsAtom),
    projects: get(environmentProjects.projectsAtom),
    scheduledTasks,
  };
}).pipe(Atom.withLabel("mobile:intent-catalog-source"));

const IntentRequest = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("openThread"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    action: Schema.Literal("sendMessage"),
    environmentId: EnvironmentId,
    threadId: ThreadId,
    text: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("newChat"),
    environmentId: EnvironmentId,
    projectId: ProjectId,
    text: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal("runScheduledTask"),
    environmentId: EnvironmentId,
    taskId: ScheduledTaskId,
  }),
]);
type IntentRequest = typeof IntentRequest.Type;

const decodeEnvelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      expiresAt: Schema.optionalKey(Schema.Finite),
      request: IntentRequest,
    }),
  ),
);

interface Reply {
  readonly ok: boolean;
  readonly message?: string;
}

function threadHref(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
}

/** Resolves once `atom` holds a value; a cold launch has none until its environment loads. */
function waitForValue<A>(atom: Atom.Atom<A | null>, timeoutMs = 15_000): Promise<A | null> {
  const current = appAtomRegistry.get(atom);
  if (current !== null) return Promise.resolve(current);
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      resolve(null);
    }, timeoutMs);
    const unsubscribe = appAtomRegistry.subscribe(atom, (value) => {
      if (value === null) return;
      clearTimeout(timeout);
      unsubscribe();
      resolve(value);
    });
  });
}

function threadTitle(ref: ThreadRef): string {
  return appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref))?.title ?? "";
}

function failureMessage(error: unknown, m: MessageResolver): string {
  return errorDisplayMessage(error, m) ?? m(msg("CoCode couldn't do that."));
}

async function perform(
  request: IntentRequest,
  expiresAt: number | undefined,
  openLink: (href: string) => void,
  m: MessageResolver,
): Promise<Reply> {
  const expired = () => expiresAt !== undefined && Date.now() >= expiresAt;
  const expiredReply = (): Reply => ({
    ok: false,
    message: m(msg("That took too long, so CoCode didn't do it. Try again.")),
  });

  switch (request.action) {
    case "openThread": {
      openLink(threadHref(request.environmentId, request.threadId));
      return { ok: true };
    }
    case "sendMessage": {
      const ref: ThreadRef = { environmentId: request.environmentId, threadId: request.threadId };
      openLink(threadHref(ref.environmentId, ref.threadId));
      startOpeningEnvironmentThread(ref.environmentId, ref.threadId);
      const [shell, config] = await Promise.all([
        waitForValue(environmentThreadShells.threadShellAtom(ref)),
        waitForValue(serverEnvironment.configValueAtom(ref.environmentId)),
      ]);
      if (shell === null || config === null) {
        return {
          ok: false,
          message: m(msg("That thread didn't load. Check that its environment is connected.")),
        };
      }
      if (expired()) return expiredReply();
      if (!readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)) {
        return {
          ok: false,
          message: m(msg("You do not have permission to send messages in this environment.")),
        };
      }
      const trimmedText = request.text.trim();
      if (trimmedText.length === 0) {
        return { ok: false, message: m(msg("Enter a message to send.")) };
      }
      const project = appAtomRegistry.get(
        environmentProjects.projectAtom({
          environmentId: ref.environmentId,
          projectId: shell.projectId,
        }),
      );
      const cwdConfig = serverConfigForCwd(
        config,
        shell.worktreePath ?? project?.workspaceRoot ?? null,
      );
      const modelSelection = resolveThreadModelSelection(cwdConfig, shell);
      if (isModelSelectionUnavailable(cwdConfig, modelSelection, shell.projectId)) {
        const { title, detail } = describeUnavailableModelSelection(
          cwdConfig,
          modelSelection,
          shell.projectId,
        );
        return { ok: false, message: `${title}. ${detail}` };
      }
      const runtimeModeDenial = managedRuntimeModeDenial(
        cwdConfig.managedPolicy,
        shell.runtimeMode,
      );
      if (runtimeModeDenial !== undefined) {
        return { ok: false, message: runtimeModeDenial };
      }
      const preferencesResult = appAtomRegistry.get(mobilePreferencesAtom);
      const activeTurnDefault = AsyncResult.isSuccess(preferencesResult)
        ? (preferencesResult.value.followUpBehavior ?? DEFAULT_FOLLOW_UP_BEHAVIOR)
        : DEFAULT_FOLLOW_UP_BEHAVIOR;
      const dispatchMode = resolveComposerDispatchMode({
        running: threadRuntimeIsActive(shell.runtime),
        alternateModifier: false,
        activeTurnDefault,
      });
      const outcome = await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.startTurn,
        {
          environmentId: ref.environmentId,
          input: {
            commandId: CommandId.make(uuidv4()),
            creationSource: "mobile",
            threadId: ref.threadId,
            message: {
              messageId: MessageId.make(uuidv4()),
              role: "user",
              text: trimmedText,
              attachments: [],
            },
            modelSelection,
            titleSeed: deriveThreadTitleSeed({ text: trimmedText, attachments: [] }, m),
            runtimeMode: shell.runtimeMode,
            interactionMode: shell.interactionMode,
            createdAt: new Date().toISOString(),
            dispatchMode,
          },
        },
        { label: threadEnvironment.startTurn.label, reportFailure: false },
      );
      if (outcome._tag === "Failure") {
        return { ok: false, message: failureMessage(squashAtomCommandFailure(outcome), m) };
      }
      return { ok: true, message: m(msg`Sent to ${{ title: threadTitle(ref) || shell.title }}.`) };
    }
    case "newChat": {
      const [project, config] = await Promise.all([
        waitForValue(
          environmentProjects.projectAtom({
            environmentId: request.environmentId,
            projectId: request.projectId,
          }),
        ),
        waitForValue(serverEnvironment.configValueAtom(request.environmentId)),
      ]);
      if (project === null || config === null) {
        return {
          ok: false,
          message: m(msg("That project didn't load. Check that its environment is connected.")),
        };
      }
      if (!readEnvironmentScope(request.environmentId, AuthOrchestrationOperateScope)) {
        return {
          ok: false,
          message: m(msg("You do not have permission to start chats in this environment.")),
        };
      }
      const trimmedText = request.text.trim();
      if (trimmedText.length === 0) {
        return { ok: false, message: m(msg("Enter a message to send.")) };
      }
      const refs = await waitForValue(
        Atom.map(
          vcsEnvironment.listRefs({
            environmentId: request.environmentId,
            input: { cwd: project.workspaceRoot, limit: 100 },
          }),
          (result) => (AsyncResult.isSuccess(result) ? result.value : null),
        ),
      );
      if (refs === null) {
        return {
          ok: false,
          message: m(msg("CoCode couldn't read the project's branches. Try again.")),
        };
      }
      if (expired()) return expiredReply();

      const resolvedSettings = resolveProjectSettings(config.settings, project.id);
      const cwdConfig = serverConfigForCwd(config, project.workspaceRoot);
      const projectDefaultModel = resolveDefaultableModelSelection(
        cwdConfig,
        resolvedSettings.settings.defaultModelSelection,
        project.id,
      );
      const modelOptions = buildModelOptions(cwdConfig, projectDefaultModel, undefined, project.id);
      const defaultSelection = resolveNewTaskModelSelection({
        draftSelection: null,
        projectDefaultSelection: projectDefaultModel,
        stickySelection: null,
        modelOptions,
      });
      const modelSelection = resolveNewThreadModelSelection({
        defaultSelection,
        explicitSelection: null,
        fallbackSelection: cwdConfig.settings.fallbackModelSelection ?? null,
        providers: cwdConfig.providers,
        settings: cwdConfig.settings,
        projectId: project.id,
        now: Date.now(),
      }).selection;
      if (modelSelection === null) {
        return {
          ok: false,
          message: m(msg("No model is available for this project. Open CoCode to configure one.")),
        };
      }
      const runtimeMode = clampManagedRuntimeMode(
        cwdConfig.managedPolicy,
        resolvedSettings.settings.defaultRuntimeMode,
      );
      if (runtimeMode === undefined) {
        return {
          ok: false,
          message:
            managedRuntimeModeDenial(
              cwdConfig.managedPolicy,
              resolvedSettings.settings.defaultRuntimeMode,
            ) ?? m(msg("No permission mode is allowed by this environment's policy.")),
        };
      }
      const runtimeModeDenial = managedRuntimeModeDenial(cwdConfig.managedPolicy, runtimeMode);
      if (runtimeModeDenial !== undefined) {
        return { ok: false, message: runtimeModeDenial };
      }

      const tracksGitRepositories = (project.trackedFolders?.length ?? 0) > 0;
      const canUseWorktree =
        !isScratchProject(project, cwdConfig.scratchWorkspaceRoot) &&
        (refs.isRepo || tracksGitRepositories);
      const workspaceMode =
        canUseWorktree && resolvedSettings.settings.defaultThreadEnvMode === "worktree"
          ? "worktree"
          : "local";
      const currentBranch =
        refs.refs.find((branch) => !branch.isRemote && branch.current)?.name ?? null;
      const startFromOrigin = refs.isRepo && resolvedSettings.settings.newWorktreesStartFromOrigin;

      const threadId = ThreadId.make(uuidv4());
      const createdAt = new Date().toISOString();
      const outcome = await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.startTurn,
        {
          environmentId: request.environmentId,
          input: buildProjectThreadStartTurnInput(
            {
              projectId: project.id,
              projectCwd: project.workspaceRoot,
              threadId,
              commandId: CommandId.make(uuidv4()),
              messageId: MessageId.make(uuidv4()),
              createdAt,
              text: trimmedText,
              uploadedAttachments: [],
              modelSelection,
              runtimeMode,
              interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
              workspaceMode,
              branch: currentBranch,
              worktreePath: null,
              startFromOrigin,
            },
            m,
          ),
        },
        { label: threadEnvironment.startTurn.label, reportFailure: false },
      );
      if (outcome._tag === "Failure") {
        return { ok: false, message: failureMessage(squashAtomCommandFailure(outcome), m) };
      }
      openLink(threadHref(request.environmentId, threadId));
      return {
        ok: true,
        message: m(msg`Started a chat in ${{ project: project.title }}.`),
      };
    }
    case "runScheduledTask": {
      if (expired()) return expiredReply();
      if (!readEnvironmentScope(request.environmentId, AuthOrchestrationOperateScope)) {
        return {
          ok: false,
          message: m(msg("You do not have permission to run scheduled tasks in this environment.")),
        };
      }
      const outcome = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.runScheduledTaskNow,
        {
          environmentId: request.environmentId,
          input: { id: request.taskId },
        },
        { label: serverEnvironment.runScheduledTaskNow.label, reportFailure: false },
      );
      if (outcome._tag === "Failure") {
        return { ok: false, message: failureMessage(squashAtomCommandFailure(outcome), m) };
      }
      return { ok: true, message: m(msg`Started ${{ title: outcome.value.task.title }}.`) };
    }
    default: {
      const unreachable: never = request;
      return unreachable;
    }
  }
}

/**
 * Answers iOS App Intents and Home Screen widget buttons, and publishes the App Intents picker
 * catalog for Siri, Shortcuts, and CoreSpotlight.
 */
export function installAppIntents(openLink: (href: string) => void): () => void {
  const subscription = addIntentRequestListener((envelopeJson) => {
    const envelope = decodeEnvelope(envelopeJson);
    if (envelope._tag === "None") return;
    const { id, expiresAt, request } = envelope.value;
    void getMessages()
      .then((m) =>
        perform(request, expiresAt, openLink, m).catch((): Reply => ({
          ok: false,
          message: m(msg("CoCode couldn't do that.")),
        })),
      )
      .catch((): Reply => ({ ok: false }))
      .then((reply) => respondToIntent(id, JSON.stringify(reply)));
  });

  if (Platform.OS !== "ios") {
    return () => subscription.remove();
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastJson: string | undefined;
  const publish = () => {
    timer = undefined;
    const { updatedAt: _ignored, ...catalog } = buildIntentCatalog(
      appAtomRegistry.get(catalogSourceAtom),
      new Date(),
    );
    // Only content changes count; the timestamp alone would republish on every tick.
    const json = JSON.stringify(catalog);
    if (json === lastJson) return;
    lastJson = json;
    setIntentCatalog(JSON.stringify({ ...catalog, updatedAt: new Date().toISOString() }));
  };
  const unsubscribe = appAtomRegistry.subscribe(catalogSourceAtom, () => {
    timer ??= setTimeout(publish, CATALOG_PUBLISH_DELAY_MS);
  });
  timer = setTimeout(publish, CATALOG_PUBLISH_DELAY_MS);

  return () => {
    unsubscribe();
    if (timer !== undefined) clearTimeout(timer);
    subscription.remove();
  };
}
