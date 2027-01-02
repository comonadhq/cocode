import type { CoCodeMcpToolId } from "@cocode/shared/cocodeMcpToolPresentation";

/**
 * All a captain can call: what it takes to talk to the user and to run threads. Whatever is
 * missing here is for its threads to do.
 */
export const CAPTAIN_TOOLS: ReadonlySet<string> = new Set<CoCodeMcpToolId>([
  "message_user",
  "user_status_update",
  "request_secret",
  "delegate_task",
  "task_status",
  "task_cancel",
  "orchestrator_capabilities",
  "cocode_thread_list",
  "cocode_thread_read",
  "cocode_thread_send",
  "cocode_thread_interrupt",
  "cocode_captain_thread",
  "cocode_pending_request",
  // Its threads may not watch: CoCode has the parent do it, and the captain passes the news on.
  "watch_pull_request",
  "unwatch_pull_request",
  "cocode_project_list",
  "cocode_environment_links",
  "cocode_environment_link",
  "schedule_task",
  "list_scheduled_tasks",
  "delete_scheduled_task",
  // Answers a request for structured output, which only the thread that got it can.
  "cocode_submit_output",
]);

export const CAPTAIN_TOOL_REFUSAL =
  "Captains cannot use this tool; delegate the work with `delegate_task` or `cocode_thread_send` instead.";
