import type { RuntimeSubagent } from "@cocode/client-runtime/state/subagentRuntime";
import { isOrchestrationV2WorkActive } from "@cocode/contracts";
import { deriveSubagentElapsedMs } from "@cocode/shared/orchestrationTiming";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { formatFraction } from "~/lib/formatFraction";
import { tickTextContent } from "~/lib/tickTextContent";

function formatElapsedSeconds(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) {
    return `${seconds}s`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours === 0) {
    return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  }
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function formatCompactElapsedSeconds(totalSeconds: number, locale: string | undefined): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  if (minutes >= 600) return `${Math.floor(minutes / 60)}h`;
  return `${formatFraction(Math.floor(minutes / 6) / 10, locale)}h`;
}

export function AgentElapsed({
  agent,
  compact = false,
}: {
  agent: Pick<RuntimeSubagent, "status" | "startedAt" | "completedAt">;
  compact?: boolean;
}) {
  const locale = useFormattingLocale();
  const live = isOrchestrationV2WorkActive(agent.status);
  const { status, startedAt, completedAt } = agent;
  if (deriveSubagentElapsedMs(agent, 0) === null) {
    return null;
  }
  return (
    <span
      ref={tickTextContent((nowMs) => {
        const elapsedMs = deriveSubagentElapsedMs({ status, startedAt, completedAt }, nowMs);
        if (elapsedMs === null) return "";
        const seconds = elapsedMs / 1000;
        return compact
          ? formatCompactElapsedSeconds(seconds, locale)
          : formatElapsedSeconds(seconds);
      }, live)}
      className="tabular-nums"
    />
  );
}
