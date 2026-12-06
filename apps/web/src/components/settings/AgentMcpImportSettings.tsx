import {
  AgentMcpImportError,
  EnvironmentAuthorizationError,
  ServerSettingsError,
  type AgentMcpCandidate,
  type AgentMcpImportRequest,
  type EnvironmentId,
  type ProjectId,
} from "@cocode/contracts";
import { squashAtomCommandFailure } from "@cocode/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

const sourceLabels = { claude: "Claude Code", codex: "Codex" };
const isImportError = Schema.is(Schema.Union([AgentMcpImportError, EnvironmentAuthorizationError]));
const isSettingsError = Schema.is(ServerSettingsError);

export function AgentMcpImportSettings({
  environmentId,
  environmentLabel,
  projectId,
  canWriteSettings,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly projectId: ProjectId | undefined;
  readonly canWriteSettings: boolean;
}) {
  const command = serverEnvironment.importMcpServer;
  const run = useAtomCommand(command, { reportFailure: false });
  const canPreview = useAtomValue(command.permissionAtom(environmentId));
  const canImport = canPreview && (projectId === undefined || canWriteSettings);
  const [candidates, setCandidates] = useState<ReadonlyArray<AgentMcpCandidate> | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function request(input: typeof AgentMcpImportRequest.Type) {
    setBusy(true);
    setMessage("");
    if (input.kind === "preview") setCandidates(null);
    const result = await run({ environmentId, input });
    setBusy(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setMessage(
        isImportError(error) ||
          (isSettingsError(error) &&
            (error.operation === "import-mcp-server-name-in-use" ||
              error.operation === "write-managed-setting"))
          ? error.message
          : "Could not complete the MCP server import request.",
      );
      return;
    }
    if (result.value.kind === "preview") {
      setCandidates(result.value.candidates);
      if (result.value.candidates.length === 0) {
        setMessage("No supported servers found in the Claude Code or Codex user settings.");
      }
      return;
    }
    if (input.kind !== "import") return;
    const { name, source } = input.selection;
    setCandidates(
      (current) => current?.filter((row) => row.name !== name || row.source !== source) ?? null,
    );
    setMessage(`Imported ${name}.`);
  }

  return (
    <>
      <SettingsRow
        title="Import from agents"
        description={`Find servers in the Claude Code and Codex user settings on ${environmentLabel}. ${projectId === undefined ? "Import for this machine." : "Import for this checkout."}`}
        status={<span role="status">{message}</span>}
        control={
          <Button
            variant="outline"
            size="sm"
            disabled={!canPreview || busy}
            onClick={() => void request({ kind: "preview" })}
          >
            {candidates === null ? "Find servers" : "Refresh servers"}
          </Button>
        }
      />
      {candidates?.map(({ name, source, revision, transport, enabled, omittedValues }) => (
        <SettingsRow
          key={`${source}:${name}`}
          title={name}
          description={[
            sourceLabels[source],
            transport === "stdio" ? "Command" : "HTTP",
            ...(enabled ? [] : ["Imports as disabled"]),
            ...(omittedValues > 0 ? ["Values to enter"] : []),
          ].join(" · ")}
          control={
            <Button
              variant="outline"
              size="sm"
              aria-label={`Import ${name} from ${sourceLabels[source]}`}
              disabled={!canImport || busy}
              onClick={() =>
                void request({
                  kind: "import",
                  selection: {
                    source,
                    name,
                    revision,
                    ...(projectId === undefined ? {} : { projectId }),
                  },
                })
              }
            >
              Import
            </Button>
          }
        />
      ))}
    </>
  );
}
