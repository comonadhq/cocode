import { useAtomValue } from "@effect/atom-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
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
import * as Result from "effect/Result";
import { useState } from "react";

import { sharedContextAccount } from "../../cloud/sharedContextState";
import { useManagedRelayEnvironments } from "../../cloud/managedRelayState";
import { requestSignInDialog } from "../../auth/AuthProvider";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useAtomCommand } from "../../state/use-atom-command";
import { useProjects, useThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SettingsRow, SettingsSection } from "./settingsLayout";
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

export function SharedContextSettings() {
  const view = useAtomValue(sharedContextAccount.viewAtom);
  const [open, setOpen] = useState(false);
  const hash = useLocation({ select: (location) => location.hash });
  const navigate = useNavigate();
  const requested = hash.replace(/^#/, "") === "shared-context";
  const cloudConfigured = hasCloudPublicConfig();
  function changeOpen(value: boolean) {
    setOpen(value);
    if (!value && requested)
      void navigate({
        to: "/settings/connections",
        hash: "",
        replace: true,
        hashScrollIntoView: false,
      });
  }
  const projects = useProjects();
  const threads = useThreadShells();
  const { environments } = useEnvironments();
  const relayEnvironments = useManagedRelayEnvironments();
  const names = new Map([
    ...environments.map((environment) => [environment.environmentId, environment.label] as const),
    ...(relayEnvironments.data ?? []).map(
      (environment) => [environment.environmentId, environment.label] as const,
    ),
  ]);
  const context: SharedContextPanel.PanelContext = {
    environments: [...names].map(([environmentId, name]) => ({ environmentId, name })),
    projects: projects.map((project) => ({
      environmentId: project.environmentId,
      localProjectId: project.id,
      name: project.title,
      path: project.workspaceRoot,
    })),
    exposures: threads.map((thread) => ({
      label: `${thread.title || "Untitled thread"} · ${names.get(thread.environmentId) ?? "Environment"}`,
      target: { _tag: "thread", environmentId: thread.environmentId, threadId: thread.id },
    })),
    offers: [],
  };
  return (
    <SettingsSection id="shared-context" title="Shared context">
      <SettingsRow
        title="Private account archive"
        description={
          cloudConfigured
            ? "Share selected work across your projects and environments."
            : "Shared context is unavailable because account services are not configured."
        }
        control={
          view.kind === "signed-out" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!cloudConfigured}
              onClick={requestSignInDialog}
            >
              {cloudConfigured ? "Sign in" : "Unavailable"}
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
              Manage shared context
            </Button>
          )
        }
      />
      <Dialog open={open || requested} onOpenChange={changeOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>Shared context</DialogTitle>
            <DialogDescription>
              Private account controls. Capture, imports and day dream each need their own approval.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {view.kind === "signed-out" ? (
              <p>
                {cloudConfigured
                  ? "Sign in to manage shared context."
                  : "Shared context is unavailable because account services are not configured."}
              </p>
            ) : view.kind === "loading" ? (
              <p role="status">Loading shared context…</p>
            ) : view.kind === "failed" ? (
              <div className="space-y-3">
                <p role="alert">{view.message}</p>
                <Button
                  variant="outline"
                  onClick={() => sharedContextAccount.refresh(appAtomRegistry)}
                >
                  Try again
                </Button>
              </div>
            ) : (
              <AccountControls key={view.sessionKey} view={view} context={context} />
            )}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </SettingsSection>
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
  const pending = view.pending || reading || (view.kind === "ready" && view.refreshing);
  const data = view.kind === "ready" ? view.data : null;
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
    <div className="space-y-5">
      {message !== null ? (
        <p role="status" className="text-sm">
          {message}
        </p>
      ) : null}
      {work !== null ? (
        <>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setWork(null)}>
            Back
          </Button>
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
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => {
                    if (work.more !== undefined) void act(work.more);
                  }}
                >
                  Next work choices
                </Button>
              )}
            </>
          ) : work.kind === "scan" ? (
            data === null ? (
              <p>Refresh the account before reviewing imports.</p>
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
            <div className="space-y-3">
              <h3 className="font-medium">{work.title}</h3>
              <PagedText text={work.text} />
              {work.confirm !== null ? (
                <Button
                  variant={
                    work.confirm.kind === "control" && work.confirm.destructive
                      ? "destructive"
                      : "default"
                  }
                  disabled={pending}
                  onClick={() => {
                    if (work.confirm !== null) void act(work.confirm);
                  }}
                >
                  {" "}
                  {work.confirm.label}
                </Button>
              ) : null}
            </div>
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
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => sharedContextAccount.refresh(appAtomRegistry)}
          >
            Refresh
          </Button>
          <SharedContextEnvironmentStatus
            session={view.session}
            context={effectiveContext}
            onStatus={(environmentId, status) => setLocal({ environmentId, status })}
          />
          {sections
            .filter((section) => section.rows.length > 0 || section.actions.length > 0)
            .map((section) => (
              <section key={section.key} className="space-y-3">
                <h3 className="font-medium">{section.title}</h3>
                {section.description ? (
                  <p className="text-sm text-muted-foreground">{section.description}</p>
                ) : null}
                <ActionButtons
                  actions={section.actions}
                  pending={pending}
                  onAction={(action) => void act(action)}
                />
                {section.rows.map((row) => (
                  <div key={row.key} className="space-y-2 border-t pt-3">
                    <h4 className="text-sm font-medium">{row.title}</h4>
                    {row.status ? <p className="text-sm">{row.status}</p> : null}
                    <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
                      {row.detail}
                    </p>
                    <ActionButtons
                      actions={row.actions}
                      pending={pending}
                      onAction={(action) => void act(action)}
                    />
                  </div>
                ))}
                {section.key === "imports" ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending}
                      onClick={() =>
                        sharedContextAccount.importsPage(appAtomRegistry, view.session, null)
                      }
                    >
                      First imports page
                    </Button>
                    {data.nextImportGrants === null ? null : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() =>
                          sharedContextAccount.importsPage(
                            appAtomRegistry,
                            view.session,
                            data.nextImportGrants,
                          )
                        }
                      >
                        Next imports page
                      </Button>
                    )}
                  </div>
                ) : null}
              </section>
            ))}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => sharedContextAccount.recordsPage(appAtomRegistry, view.session, null)}
            >
              First records page
            </Button>
            {data.nextRecords !== null ? (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() =>
                  sharedContextAccount.recordsPage(appAtomRegistry, view.session, data.nextRecords)
                }
              >
                Next records page
              </Button>
            ) : null}
          </div>
        </>
      )}
    </div>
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
    <div className="flex flex-wrap gap-2">
      {actions.map((action) => (
        <Button
          key={`${action.kind}-${action.label}`}
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => onAction(action)}
        >
          {action.label}
        </Button>
      ))}
    </div>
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
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <h3 className="font-medium">{form.title}</h3>
      <p className="text-sm text-muted-foreground">{form.description}</p>
      {form.fields.map((item) => (
        <label key={item.name} className="block space-y-1.5">
          <span className="text-sm font-medium">{item.label}</span>
          {item.kind === "choice" ? (
            <Select
              value={values[item.name] ?? ""}
              onValueChange={(value) => change(item.name, value ?? "")}
              disabled={pending}
            >
              <SelectTrigger>
                <SelectValue placeholder={`Choose ${item.label.toLowerCase()}`} />
              </SelectTrigger>
              <SelectPopup>
                {item.choices?.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : item.kind === "multiline" ? (
            <Textarea
              value={values[item.name] ?? ""}
              onChange={(event) => change(item.name, event.target.value)}
              disabled={pending}
              required={item.required}
            />
          ) : (
            <Input
              type={item.kind === "number" ? "number" : item.kind === "time" ? "time" : "text"}
              value={values[item.name] ?? ""}
              onChange={(event) => change(item.name, event.target.value)}
              disabled={pending}
              required={item.required}
            />
          )}
        </label>
      ))}
      {error !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {form.submitLabel}
      </Button>
    </form>
  );
}

function PagedText({ text }: { readonly text: string }) {
  const [page, setPage] = useState(0);
  const pages = SharedContextPanel.reviewTextPages(text);
  const count = pages.length;
  return (
    <div className="space-y-2">
      <Textarea readOnly value={pages[page] ?? ""} aria-label="Reviewed content" />
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>
          Previous
        </Button>
        <span className="text-xs">
          Page {page + 1} of {count}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={page + 1 >= count}
          onClick={() => setPage(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}

function failureMessage(error: unknown) {
  return error instanceof Error ? error.message : "The request could not finish. Try again.";
}
