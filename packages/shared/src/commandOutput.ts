import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2TurnItem,
} from "@cocode/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

type CommandItem = Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }>;

// The first orchestrator wrote compact SDK Bash JSON before the adapter normalized it.
const RAW_CLAUDE_OUTPUT_START = DateTime.makeUnsafe("2026-10-02T19:22:22Z");
const RAW_CLAUDE_OUTPUT_END = DateTime.makeUnsafe("2026-10-04T10:58:54Z");

const decodeBashResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ stdout: Schema.String, stderr: Schema.String, interrupted: Schema.Boolean }),
  ),
);

export function commandItemOutput(item: CommandItem): string | undefined {
  const output = item.output;
  if (
    output === undefined ||
    item.nativeItemRef?.driver !== "claudeAgent" ||
    isOrchestrationV2WorkActive(item.status) ||
    !output.startsWith('{"stdout"') ||
    !output.endsWith("}")
  ) {
    return output;
  }

  const writtenAt = item.completedAt ?? item.updatedAt;
  if (
    DateTime.isLessThan(writtenAt, RAW_CLAUDE_OUTPUT_START) ||
    !DateTime.isLessThan(writtenAt, RAW_CLAUDE_OUTPUT_END)
  ) {
    return output;
  }

  const result = decodeBashResult(output);
  if (Option.isNone(result)) return output;
  const stdout = result.value.stdout.trim().length > 0 ? result.value.stdout : "";
  const stderr = result.value.stderr.trim().length > 0 ? result.value.stderr : "";
  return stdout && stderr && !stdout.endsWith("\n") ? `${stdout}\n${stderr}` : stdout + stderr;
}
