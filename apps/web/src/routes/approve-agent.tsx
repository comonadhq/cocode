import { createFileRoute } from "@tanstack/react-router";

import { ApproveAgentSurface } from "../components/auth/ApproveAgentSurface";

export const Route = createFileRoute("/approve-agent")({ component: ApproveAgentSurface });
