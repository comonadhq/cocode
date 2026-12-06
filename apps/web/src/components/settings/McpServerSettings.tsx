import type {
  EnvironmentId,
  McpServerConfig,
  McpServerSettingsInput,
  McpServerSettingsResult,
  ProjectId,
  ServerSettings,
} from "@cocode/contracts";
import type { AtomCommandResult } from "@cocode/client-runtime/state/runtime";
import { resolveProjectSettings } from "@cocode/shared/projectSettings";
import { useAtomValue } from "@effect/atom-react";
import { useId, useState } from "react";

import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMcpSignInDialog } from "../chat/McpSignInDialog";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import {
  type McpServerDraft,
  type McpVariableDraft,
  configOf,
  draftOf,
  draftProblem,
  keepsSavedOAuthSecret,
  keepsSavedValue,
  newVariableDraft,
} from "./mcpServerForm.logic";
import { SettingsRow } from "./settingsLayout";

const command = serverEnvironment.configureMcpServer;
type RunServerSettings = (
  input: McpServerSettingsInput,
) => Promise<AtomCommandResult<McpServerSettingsResult, unknown>>;

export function McpServerSettings({
  environmentId,
  projectId,
  settings,
  editingDisabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | undefined;
  readonly settings: ServerSettings;
  readonly editingDisabled: boolean;
}) {
  const runCommand = useAtomCommand(command, { reportFailure: false });
  const allowed = useAtomValue(command.permissionAtom(environmentId));
  const [editor, setEditor] = useState<{
    readonly name: string;
    readonly config?: McpServerConfig;
  } | null>(null);
  const projectEntries =
    projectId === undefined ? undefined : settings.projectSettingsOverrides[projectId]?.mcpServers;
  const owned = projectId === undefined ? settings.mcpServers : projectEntries;
  const effective = resolveProjectSettings(settings, projectId ?? null).settings.mcpServers;
  const selection = projectId === undefined ? {} : { projectId };
  const canEdit = allowed && !editingDisabled;
  const servers = Object.entries(effective).sort(([left], [right]) => left.localeCompare(right));
  const canSignIn = allowed && settings.mcpGatewayEnabled;
  const statuses = useEnvironmentQuery(
    canSignIn && servers.some(([, config]) => config.transport.type === "http")
      ? serverEnvironment.mcpServerSignInStatuses({
          environmentId,
          input: { environmentId, ...selection },
        })
      : null,
  );
  const signInByName = new Map(
    statuses.data?.kind === "statuses"
      ? statuses.data.servers.map(({ server, signedIn }) => [server, signedIn])
      : [],
  );
  const groups = {
    "Signed in": new Array<(typeof servers)[number]>(),
    "Available for sign-in": new Array<(typeof servers)[number]>(),
    "Other servers": new Array<(typeof servers)[number]>(),
  };
  for (const entry of servers) {
    const [name, config] = entry;
    const status = signInByName.get(name);
    const group =
      config.transport.type === "http" && status === true
        ? "Signed in"
        : config.transport.type === "http" && config.enabled && status === false
          ? "Available for sign-in"
          : "Other servers";
    groups[group].push(entry);
  }
  const run = async (input: McpServerSettingsInput) => {
    const result = await runCommand({ environmentId, input });
    if (
      result._tag === "Success" &&
      (result.value.kind === "saved" ||
        result.value.kind === "signedIn" ||
        result.value.kind === "signedOut")
    ) {
      statuses.refresh();
    }
    return result;
  };

  return (
    <>
      {servers.length > 0 ? (
        <Table aria-label="MCP servers">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Server</TableHead>
              <TableHead scope="col">Configuration</TableHead>
              <TableHead scope="col">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          {Object.entries(groups).map(([label, entries]) =>
            entries.length === 0 ? null : (
              <TableBody key={label} aria-label={label}>
                {label === "Other servers" && entries.length === servers.length ? null : (
                  <TableRow>
                    <TableHead scope="rowgroup" colSpan={3}>
                      {label}
                    </TableHead>
                  </TableRow>
                )}
                {entries.map(([name, config]) => (
                  <TableRow key={name}>
                    <TableHead scope="row">{name}</TableHead>
                    <TableCell>
                      {[
                        config.transport.type === "http" ? "HTTP" : "Command",
                        config.enabled ? "Enabled" : "Disabled",
                        ...(projectId !== undefined &&
                        projectEntries?.[name]?.transport === undefined
                          ? ["Inherited"]
                          : []),
                      ].join(" · ")}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap justify-end gap-2">
                        {canSignIn && config.transport.type === "http" ? (
                          <McpServerAccount
                            server={name}
                            projectId={projectId}
                            run={run}
                            enabled={config.enabled}
                            signedIn={signInByName.get(name)}
                          />
                        ) : null}
                        {canEdit && owned?.[name]?.transport !== undefined ? (
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`Edit ${name}`}
                            onClick={() => setEditor({ name, config })}
                          >
                            Edit
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            ),
          )}
        </Table>
      ) : null}
      {canEdit ? (
        <SettingsRow
          title="Add an MCP server"
          control={
            <Button variant="outline" size="sm" onClick={() => setEditor({ name: "" })}>
              Add server
            </Button>
          }
        />
      ) : null}
      <Dialog
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
      >
        <DialogPopup>
          {editor === null ? null : (
            <McpServerEditor
              key={editor.name}
              name={editor.name}
              previous={editor.config}
              taken={new Set(Object.keys(owned ?? {}).filter((name) => name !== editor.name))}
              save={(server, config) => run({ ...selection, kind: "save", server, config })}
              onClose={() => setEditor((current) => (current === editor ? null : current))}
            />
          )}
        </DialogPopup>
      </Dialog>
    </>
  );
}

function McpServerAccount({
  server,
  projectId,
  enabled,
  signedIn,
  run,
}: {
  readonly server: string;
  readonly projectId: ProjectId | undefined;
  readonly enabled: boolean;
  readonly signedIn: boolean | undefined;
  readonly run: RunServerSettings;
}) {
  const target = { server, ...(projectId === undefined ? {} : { projectId }) };
  const [signingOut, setSigningOut] = useState(false);
  const signIn = useMcpSignInDialog({
    server,
    start: async () => {
      const status = await run({ ...target, kind: "status" });
      if (status._tag === "Failure")
        return { ok: false, message: formatEnvironmentQueryError(status.cause) };
      if (status.value.kind === "status" && status.value.signedIn) return { ok: true, value: null };
      const result = await run({ ...target, kind: "start" });
      if (result._tag === "Failure")
        return { ok: false, message: formatEnvironmentQueryError(result.cause) };
      return result.value.kind === "started"
        ? { ok: true, value: result.value.authorizationUrl }
        : { ok: false, message: "The server did not start sign-in." };
    },
    complete: async (callbackUrl) => {
      const result = await run({ ...target, kind: "complete", callbackUrl });
      return result._tag === "Failure"
        ? { ok: false, message: formatEnvironmentQueryError(result.cause) }
        : { ok: true, value: undefined };
    },
  });
  const signOut = async () => {
    setSigningOut(true);
    const result = await run({ ...target, kind: "signOut" });
    setSigningOut(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: `Could not sign out of ${server}`,
        description: formatEnvironmentQueryError(result.cause),
      });
    } else {
      toastManager.add({ type: "success", title: `Signed out of ${server}` });
    }
  };
  return (
    <>
      {signedIn === true ? null : (
        <Button
          variant="outline"
          size="sm"
          aria-label={`Sign in to ${server}`}
          disabled={!enabled || signingOut}
          onClick={() => void signIn.begin()}
        >
          Sign in
        </Button>
      )}
      {signedIn === false ? null : (
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Sign out of ${server}`}
          disabled={signingOut}
          onClick={() => void signOut()}
        >
          Sign out
        </Button>
      )}
      {signIn.dialog}
    </>
  );
}

function McpServerEditor({
  name,
  previous,
  taken,
  save,
  onClose,
}: {
  readonly name: string;
  readonly previous: McpServerConfig | undefined;
  readonly taken: ReadonlySet<string>;
  readonly save: (server: string, config: McpServerConfig | null) => ReturnType<RunServerSettings>;
  readonly onClose: () => void;
}) {
  const formId = useId();
  const [draft, setDraft] = useState(() => draftOf(name, previous?.transport));
  const [enabled, setEnabled] = useState(previous?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState(false);
  const update = (patch: Partial<McpServerDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  const updateVariable = (id: number, patch: Partial<McpVariableDraft>) =>
    setDraft((current) => ({
      ...current,
      variables: current.variables.map((variable) =>
        variable.id === id ? { ...variable, ...patch } : variable,
      ),
    }));
  const updateOAuth = (patch: Partial<McpServerDraft["oauth"]>) =>
    setDraft((current) => ({ ...current, oauth: { ...current.oauth, ...patch } }));
  const submit = async () => {
    const problem = remove ? undefined : draftProblem(draft, taken);
    if (problem !== undefined) {
      setError(
        problem.reason === "taken"
          ? "This server name is already in use."
          : `Check the ${problem.field === "variable" ? "header or environment variable" : problem.field} and try again.`,
      );
      return;
    }
    setBusy(true);
    setError("");
    const result = await save(
      draft.name.trim(),
      remove ? null : { ...configOf(draft, previous), enabled },
    );
    setBusy(false);
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause));
    else onClose();
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {remove ? `Remove ${name}` : previous === undefined ? "Add MCP server" : `Edit ${name}`}
        </DialogTitle>
        <DialogDescription>
          {remove
            ? "This removes the server configuration from this scope."
            : "New agent sessions use this configuration."}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <form
          id={formId}
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {remove ? null : (
            <>
              <label>
                Name
                <Input
                  value={draft.name}
                  readOnly={previous !== undefined}
                  onChange={(event) => update({ name: event.target.value })}
                />
              </label>
              <div className="flex gap-2" role="group" aria-label="Transport">
                <Button
                  size="sm"
                  variant={draft.kind === "stdio" ? "default" : "outline"}
                  aria-pressed={draft.kind === "stdio"}
                  onClick={() => update({ kind: "stdio" })}
                >
                  Command
                </Button>
                <Button
                  size="sm"
                  variant={draft.kind === "http" ? "default" : "outline"}
                  aria-pressed={draft.kind === "http"}
                  onClick={() => update({ kind: "http" })}
                >
                  HTTP
                </Button>
              </div>
              {draft.kind === "http" ? (
                <label>
                  URL
                  <Input
                    value={draft.url}
                    onChange={(event) => update({ url: event.target.value })}
                  />
                </label>
              ) : (
                <>
                  <label>
                    Command
                    <Input
                      value={draft.command}
                      onChange={(event) => update({ command: event.target.value })}
                    />
                  </label>
                  <label>
                    Arguments, one per line
                    <Textarea
                      value={draft.args}
                      onChange={(event) => update({ args: event.target.value })}
                    />
                  </label>
                </>
              )}
              <div className="grid gap-2">
                {draft.variables.map((variable) => (
                  <div key={variable.id} className="grid gap-2 rounded-md border p-3">
                    <label>
                      {draft.kind === "http" ? "Header name" : "Variable name"}
                      <Input
                        value={variable.name}
                        onChange={(event) =>
                          updateVariable(variable.id, { name: event.target.value })
                        }
                      />
                    </label>
                    <label>
                      Value
                      <Input
                        type={variable.sensitive ? "password" : "text"}
                        autoComplete="off"
                        placeholder={keepsSavedValue(variable) ? "Saved value" : undefined}
                        value={variable.value}
                        onChange={(event) =>
                          updateVariable(variable.id, { value: event.target.value })
                        }
                      />
                    </label>
                    <label className="flex items-center gap-2">
                      <Checkbox
                        checked={variable.sensitive}
                        onCheckedChange={(value) =>
                          updateVariable(variable.id, { sensitive: value === true })
                        }
                      />
                      Keep value secret
                    </label>
                    <div>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          update({
                            variables: draft.variables.filter(({ id }) => id !== variable.id),
                          })
                        }
                      >
                        Remove {draft.kind === "http" ? "header" : "variable"}
                      </Button>
                    </div>
                  </div>
                ))}
                <div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => update({ variables: [...draft.variables, newVariableDraft()] })}
                  >
                    Add {draft.kind === "http" ? "header" : "variable"}
                  </Button>
                </div>
              </div>
              {draft.kind === "http" ? (
                <>
                  <label className="flex items-center gap-2">
                    <Checkbox
                      checked={draft.oauth.manual}
                      onCheckedChange={(value) => updateOAuth({ manual: value === true })}
                    />
                    Use a registered OAuth client
                  </label>
                  {draft.oauth.manual ? (
                    <>
                      <label>
                        Client ID
                        <Input
                          value={draft.oauth.clientId}
                          onChange={(event) => updateOAuth({ clientId: event.target.value })}
                        />
                      </label>
                      <label>
                        Client secret
                        <Input
                          type="password"
                          autoComplete="off"
                          value={draft.oauth.clientSecret}
                          placeholder={
                            keepsSavedOAuthSecret(draft, previous) ? "Saved secret" : undefined
                          }
                          onChange={(event) => updateOAuth({ clientSecret: event.target.value })}
                        />
                      </label>
                      {keepsSavedOAuthSecret(draft, previous) ? (
                        <div>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => updateOAuth({ secretSaved: false, clientSecret: "" })}
                          >
                            Clear saved secret
                          </Button>
                        </div>
                      ) : null}
                      <label>
                        Issuer
                        <Input
                          value={draft.oauth.issuer}
                          onChange={(event) => updateOAuth({ issuer: event.target.value })}
                        />
                      </label>
                      <label>
                        Token endpoint
                        <Input
                          value={draft.oauth.tokenEndpoint}
                          onChange={(event) => updateOAuth({ tokenEndpoint: event.target.value })}
                        />
                      </label>
                    </>
                  ) : null}
                </>
              ) : null}
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={enabled}
                  onCheckedChange={(value) => setEnabled(value === true)}
                />
                Enabled
              </label>
            </>
          )}
          {error.length > 0 ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {error}
            </p>
          ) : null}
        </form>
      </DialogPanel>
      <DialogFooter variant="bare">
        {previous !== undefined && !remove ? (
          <Button variant="ghost" disabled={busy} onClick={() => setRemove(true)}>
            Remove server
          </Button>
        ) : null}
        <Button variant="outline" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" form={formId} disabled={busy}>
          {remove ? "Remove" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
}
