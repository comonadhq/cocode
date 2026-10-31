import { createFileRoute } from "@tanstack/react-router";

import { OutsideAgentsSettings } from "../components/settings/mcp/OutsideAgentsSettings";

export const Route = createFileRoute("/_chat/settings/mcp")({
  component: OutsideAgentsSettings,
});
