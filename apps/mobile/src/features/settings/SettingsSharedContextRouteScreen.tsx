import { useAtomValue } from "@effect/atom-react";
import {
  SharedContextAccount,
  SharedContextLocal,
  SharedContextPanel,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts";
import type { ProviderRootGrant } from "@cocode/contracts/sharedContext";
import type { SharedContextStatusResult } from "@cocode/contracts/sharedContextRpc";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import type { UserControlCommand } from "@cocode/contracts/sharedContext";
import { useNavigation } from "@react-navigation/native";
import * as Result from "effect/Result";
import { useState } from "react";
import { View } from "react-native";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { sharedContextAccount } from "../cloud/sharedContextState";
import { useManagedRelayEnvironments } from "../cloud/managedRelayState";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { useProjects, useThreadShells } from "../../state/entities";
import { appAtomRegistry } from "../../state/atom-registry";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SelectionRow } from "../../components/ui/SelectionRow";
import {
  SharedContextEnvironmentStatus,
  SharedContextImportReview,
} from "./SharedContextEnvironmentControls";

type Work =
  | {
      readonly kind: "form";
      readonly form: SharedContextPanel.PanelForm;
      readonly more?: SharedContextPanel.PanelAction;
    }
  | { readonly kind: "scan"; readonly root: ProviderRootGrant }
  | {
      readonly kind: "preview";
      readonly title: string;
      readonly text: string;
      readonly confirm: SharedContextPanel.PanelAction | null;
    };

export function SettingsSharedContextRouteScreen() {
  const view = useAtomValue(sharedContextAccount.viewAtom);
  const projects = useProjects();
  const threads = useThreadShells();
  const environments = useManagedRelayEnvironments();
  const navigation = useNavigation();
  const context: SharedContextPanel.PanelContext = {
    environments: (environments.data ?? []).map((environment) => ({
      environmentId: environment.environmentId,
      name: environment.label,
    })),
    projects: projects.map((project) => ({
      environmentId: project.environmentId,
      localProjectId: project.id,
      name: project.title,
      path: project.workspaceRoot,
    })),
    exposures: threads.map((thread) => ({
      label: thread.title || "Untitled thread",
      target: { _tag: "thread", environmentId: thread.environmentId, threadId: thread.id },
    })),
    offers: [],
  };
  return (
    <SettingsScreen title="Shared context">
      <ScreenScrollView
        className="flex-1"
        contentContainerClassName="gap-5 p-5 pb-16"
        keyboardShouldPersistTaps="handled"
        contentInsetAdjustmentBehavior="automatic"
      >
        {view.kind === "signed-out" ? (
          <SettingsSection
            title="Private account archive"
            footer="Shared context keeps selected work across your projects and environments."
          >
            <View className="gap-3 p-4">
              <AppText>
                {hasCloudPublicConfig()
                  ? "Sign in to manage shared context."
                  : "Account services are not configured for this app."}
              </AppText>
              <Button
                label="Sign in"
                disabled={!hasCloudPublicConfig()}
                onPress={() => navigation.navigate("SettingsAuth")}
              />
            </View>
          </SettingsSection>
        ) : view.kind === "loading" ? (
          <AppText accessibilityRole="text">Loading shared context…</AppText>
        ) : view.kind === "failed" ? (
          <View className="gap-3">
            <AppText accessibilityRole="alert">{view.message}</AppText>
            <Button
              label="Try again"
              onPress={() => sharedContextAccount.refresh(appAtomRegistry)}
            />
          </View>
        ) : (
          <AccountControls key={view.sessionKey} view={view} context={context} />
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function AccountControls({
  view,
  context,
}: {
  readonly view: Extract<
    SharedContextAccount.SharedContextAccountView,
    { readonly kind: "ready" | "disabled" }
  >;
  readonly context: SharedContextPanel.PanelContext;
}) {
  const submit = useAtomCommand(sharedContextAccount.control, { reportFailure: false });
  const query = useAtomCommand(sharedContextAccount.query, { reportFailure: false });
  const [work, setWork] = useState<Work | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [local, setLocal] = useState<{
    readonly environmentId: EnvironmentId;
    readonly status: SharedContextStatusResult;
  } | null>(null);
  const effectiveContext =
    local === null
      ? context
      : SharedContextLocal.withStatus(
          context,
          local.environmentId,
          local.status,
          view.session.accountId,
        );
  const data = view.kind === "ready" ? view.data : null;
  const pending = view.pending || reading || (view.kind === "ready" && view.refreshing);
  async function save(command: UserControlCommand) {
    const result = await submit({ session: view.session, command });
    if (result._tag === "Failure") {
      setMessage(failureMessage(squashAtomCommandFailure(result)));
      return;
    }
    setMessage(SharedContextPanel.receiptMessage(result.value));
    if (result.value.outcome._tag !== "rejected") setWork(null);
  }
  async function act(action: SharedContextPanel.PanelAction) {
    setMessage(null);
    switch (action.kind) {
      case "form":
        setWork({ kind: "form", form: action.form });
        return;
      case "control":
        if (action.confirmation !== undefined) {
          setWork({
            kind: "preview",
            title: action.label,
            text: action.confirmation,
            confirm: SharedContextPanel.confirmed(action),
          });
          return;
        }
        await save(action.command);
        return;
      case "scan":
        setWork({ kind: "scan", root: action.root });
        return;
      case "work-scope": {
        if (data === null) return;
        setReading(true);
        const result = await query({
          session: view.session,
          query: {
            _tag: "records",
            sharedProjectId: action.link.sharedProjectId,
            kinds: ["working-snapshot"],
            after: action.after,
            limit: 50,
          },
        });
        setReading(false);
        if (result._tag === "Failure") {
          setMessage(failureMessage(squashAtomCommandFailure(result)));
          return;
        }
        if (result.value._tag !== "records") {
          setMessage("Work choices are unavailable. Refresh and try again.");
          return;
        }
        setWork({
          kind: "form",
          form: SharedContextPanel.workScopeForm(data, action.link, result.value.records),
          ...(result.value.next === null ? {} : { more: { ...action, after: result.value.next } }),
        });
        return;
      }
      case "forget":
      case "delete":
      case "query": {
        if (data === null) return;
        setReading(true);
        const request =
          action.kind === "forget"
            ? ({ _tag: "forget-preview", record: action.record } as const)
            : action.kind === "delete"
              ? ({ _tag: "deletion-preview", scope: action.scope } as const)
              : action.query;
        const result = await query({ session: view.session, query: request });
        setReading(false);
        if (result._tag === "Failure") {
          setMessage(failureMessage(squashAtomCommandFailure(result)));
          return;
        }
        setWork({
          kind: "preview",
          ...SharedContextPanel.previewResult(
            result.value,
            data,
            action.kind === "query" ? action.request : undefined,
          ),
        });
        return;
      }
      default: {
        const unhandled: never = action;
        return unhandled;
      }
    }
  }
  const sections = data === null ? [] : SharedContextPanel.buildSections(data, effectiveContext);
  return (
    <View className="gap-5">
      {message !== null ? <AppText accessibilityRole="alert">{message}</AppText> : null}
      {work !== null ? (
        <>
          <Button label="Back" tone="text" disabled={pending} onPress={() => setWork(null)} />
          {work.kind === "form" ? (
            <>
              <AccountForm
                key={work.form.key ?? work.form.title}
                form={work.form}
                pending={pending}
                onSubmit={(command) => void save(command)}
              />
              {work.more === undefined ? null : (
                <Button
                  label="Next work choices"
                  disabled={pending}
                  onPress={() => {
                    if (work.more !== undefined) void act(work.more);
                  }}
                />
              )}
            </>
          ) : work.kind === "scan" ? (
            data === null ? (
              <AppText>Refresh the account before reviewing imports.</AppText>
            ) : (
              <SharedContextImportReview
                session={view.session}
                root={work.root}
                context={effectiveContext}
                links={data.overview.links}
                onMessage={setMessage}
              />
            )
          ) : (
            <SettingsSection title={work.title}>
              <View className="gap-3 p-4">
                <PagedText text={work.text} />
                {work.confirm !== null ? (
                  <Button
                    label={work.confirm.label}
                    tone={
                      work.confirm.kind === "control" && work.confirm.destructive
                        ? "danger"
                        : "primary"
                    }
                    disabled={pending}
                    onPress={() => {
                      if (work.confirm !== null) void act(work.confirm);
                    }}
                  />
                ) : null}
              </View>
            </SettingsSection>
          )}
        </>
      ) : data === null ? (
        <AccountForm
          form={SharedContextPanel.capacityForm()}
          pending={pending}
          onSubmit={(command) => void save(command)}
        />
      ) : (
        <>
          <Button
            label="Refresh"
            disabled={pending}
            onPress={() => sharedContextAccount.refresh(appAtomRegistry)}
          />
          <SharedContextEnvironmentStatus
            session={view.session}
            context={effectiveContext}
            onStatus={(environmentId, status) => setLocal({ environmentId, status })}
          />
          {sections
            .filter((section) => section.rows.length > 0 || section.actions.length > 0)
            .map((section) => (
              <SettingsSection key={section.key} title={section.title} footer={section.description}>
                <View className="gap-4 p-4">
                  <ActionButtons
                    actions={section.actions}
                    pending={pending}
                    onAction={(action) => void act(action)}
                  />
                  {section.rows.map((row) => (
                    <View key={row.key} className="gap-2 border-t border-border pt-3">
                      <AppText className="font-cocode-medium">{row.title}</AppText>
                      {row.status ? <AppText textRole="footnote">{row.status}</AppText> : null}
                      <AppText className="text-foreground-muted">{row.detail}</AppText>
                      <ActionButtons
                        actions={row.actions}
                        pending={pending}
                        onAction={(action) => void act(action)}
                      />
                    </View>
                  ))}
                  {section.key === "imports" ? (
                    <View className="flex-row flex-wrap gap-2">
                      <Button
                        label="First imports page"
                        disabled={pending}
                        onPress={() =>
                          sharedContextAccount.importsPage(appAtomRegistry, view.session, null)
                        }
                      />
                      {data.nextImportGrants === null ? null : (
                        <Button
                          label="Next imports page"
                          disabled={pending}
                          onPress={() =>
                            sharedContextAccount.importsPage(
                              appAtomRegistry,
                              view.session,
                              data.nextImportGrants,
                            )
                          }
                        />
                      )}
                    </View>
                  ) : null}
                </View>
              </SettingsSection>
            ))}
          <View className="flex-row flex-wrap gap-2">
            <Button
              label="First records page"
              disabled={pending}
              onPress={() => sharedContextAccount.recordsPage(appAtomRegistry, view.session, null)}
            />
            {data.nextRecords !== null ? (
              <Button
                label="Next records page"
                disabled={pending}
                onPress={() =>
                  sharedContextAccount.recordsPage(appAtomRegistry, view.session, data.nextRecords)
                }
              />
            ) : null}
          </View>
        </>
      )}
    </View>
  );
}

function ActionButtons({
  actions,
  pending,
  onAction,
}: {
  readonly actions: ReadonlyArray<SharedContextPanel.PanelAction>;
  readonly pending: boolean;
  readonly onAction: (action: SharedContextPanel.PanelAction) => void;
}) {
  return (
    <View className="flex-row flex-wrap gap-2">
      {actions.map((action) => (
        <Button
          key={`${action.kind}-${action.label}`}
          label={action.label}
          disabled={pending}
          onPress={() => onAction(action)}
        />
      ))}
    </View>
  );
}

function AccountForm({
  form,
  pending,
  onSubmit,
}: {
  readonly form: SharedContextPanel.PanelForm;
  readonly pending: boolean;
  readonly onSubmit: (command: UserControlCommand) => void;
}) {
  const [values, setValues] = useState(() => SharedContextPanel.initialValues(form));
  const [error, setError] = useState<string | null>(null);
  function change(name: string, value: string) {
    setValues((current) => ({ ...current, [name]: value }));
  }
  function save() {
    const result = SharedContextPanel.buildControl(form, values);
    if (Result.isFailure(result)) {
      setError(result.failure.message);
      return;
    }
    setError(null);
    onSubmit(result.success);
  }
  return (
    <SettingsSection title={form.title} footer={form.description}>
      <View className="gap-4 p-4">
        {form.fields.map((item) => (
          <View key={item.name} className="gap-2">
            <AppText className="font-cocode-medium">{item.label}</AppText>
            {item.kind === "choice" ? (
              item.choices?.map((option) => (
                <SelectionRow
                  key={option.value}
                  title={option.label}
                  selected={values[item.name] === option.value}
                  disabled={pending}
                  onPress={() => change(item.name, option.value)}
                />
              ))
            ) : (
              <AppTextInput
                accessibilityLabel={item.label}
                value={values[item.name] ?? ""}
                onChangeText={(value) => change(item.name, value)}
                editable={!pending}
                multiline={item.kind === "multiline"}
                keyboardType={item.kind === "number" ? "decimal-pad" : "default"}
                autoCapitalize={item.kind === "multiline" ? "sentences" : "none"}
              />
            )}
          </View>
        ))}
        {error !== null ? (
          <AppText accessibilityRole="alert" className="text-danger">
            {error}
          </AppText>
        ) : null}
        <Button label={form.submitLabel} tone="primary" disabled={pending} onPress={save} />
      </View>
    </SettingsSection>
  );
}

function PagedText({ text }: { readonly text: string }) {
  const [page, setPage] = useState(0);
  const pages = SharedContextPanel.reviewTextPages(text);
  const count = pages.length;
  return (
    <View className="gap-3">
      <AppText selectable>{pages[page] ?? ""}</AppText>
      <View className="flex-row flex-wrap items-center gap-2">
        <Button label="Previous" disabled={page === 0} onPress={() => setPage(page - 1)} />
        <AppText textRole="footnote">
          Page {page + 1} of {count}
        </AppText>
        <Button label="Next" disabled={page + 1 >= count} onPress={() => setPage(page + 1)} />
      </View>
    </View>
  );
}

function failureMessage(error: unknown) {
  return error instanceof Error ? error.message : "The request could not finish. Try again.";
}
