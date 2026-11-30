import chatgptLogo from "./logos/chatgpt.png";
import claudeLogo from "./logos/claude.png";
import grokBotLogo from "./logos/grokbot.png";
import hermesLogo from "./logos/hermes.png";
import instinctLogo from "./logos/instinct.png";
import museLogo from "./logos/muse.png";
import openClawLogo from "./logos/openclaw.png";
import pokeLogo from "./logos/poke.png";

export type McpClientSetup =
  | { readonly _tag: "Commands"; readonly commands: (mcpUrl: string) => string }
  | {
      readonly _tag: "ConfigFile";
      readonly file: string;
      readonly config: (mcpUrl: string) => string;
    }
  | { readonly _tag: "Steps"; readonly steps: ReadonlyArray<string> };

type McpClientHandoff =
  | { readonly _tag: "Open"; readonly url: (mcpUrl: string) => string }
  | { readonly _tag: "CopyUrl"; readonly url: string }
  | {
      readonly _tag: "Message";
      readonly url: string;
      readonly appUrl?: (message: string) => string;
      readonly message: (mcpUrl: string) => string;
    };

export interface McpClientGuide {
  readonly id: string;
  readonly name: string;
  readonly logo?: string;
  readonly reach: "any" | "internet";
  readonly setup: McpClientSetup;
  readonly note: string | null;
  readonly docsUrl: string | null;
  readonly handoff?: McpClientHandoff;
}

export const MCP_CLIENT_GUIDES: ReadonlyArray<McpClientGuide> = [
  {
    id: "claude-code",
    name: "Claude Code",
    reach: "any",
    setup: {
      _tag: "Commands",
      commands: (mcpUrl) =>
        `claude mcp add --transport http cocode ${mcpUrl}\nclaude mcp login cocode`,
    },
    note: "On a machine without a browser, add --no-browser to the login command.",
    docsUrl: "https://code.claude.com/docs/en/mcp",
  },
  {
    id: "codex",
    name: "Codex",
    reach: "any",
    setup: {
      _tag: "Commands",
      commands: (mcpUrl) => `codex mcp add cocode --url ${mcpUrl}\ncodex mcp login cocode`,
    },
    note: "Codex does not sign in when you add the server. Run the login command too.",
    docsUrl: "https://developers.openai.com/codex/mcp",
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    logo: chatgptLogo,
    reach: "internet",
    setup: {
      _tag: "Steps",
      steps: [
        "Open chatgpt.com/plugins on the web, then select + and Add custom MCP server.",
        "Set the server URL to the address below.",
        "Choose OAuth for authentication.",
        "Create it as a plugin, then install it and approve the sign-in.",
      ],
    },
    note: null,
    docsUrl: "https://developers.openai.com/api/docs/guides/custom-mcp-server",
    handoff: { _tag: "CopyUrl", url: "https://chatgpt.com/plugins" },
  },
  {
    id: "claude",
    name: "Claude",
    logo: claudeLogo,
    reach: "internet",
    setup: {
      _tag: "Steps",
      steps: [
        "In Claude, open Customize, then Connectors.",
        "Choose Add custom connector and paste the URL below.",
        "The Free plan allows one custom connector.",
        "Approve the sign-in page that opens.",
      ],
    },
    note: "Claude connects from Anthropic's cloud, not from your device.",
    docsUrl: "https://claude.com/docs/connectors/building/directory-vs-custom",
    handoff: {
      _tag: "Open",
      url: (mcpUrl) =>
        `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=CoCode&connectorUrl=${encodeURIComponent(mcpUrl)}`,
    },
  },
  {
    id: "poke",
    name: "Poke",
    logo: pokeLogo,
    reach: "internet",
    setup: {
      _tag: "Steps",
      steps: ["Open poke.com/integrations/new.", "Paste the URL and add the integration."],
    },
    note: null,
    docsUrl: "https://poke.com/docs/mcp-servers",
    handoff: {
      _tag: "Open",
      url: (mcpUrl) =>
        `https://poke.com/integrations/new?name=CoCode&url=${encodeURIComponent(mcpUrl)}`,
    },
  },
  {
    id: "grok-bot",
    name: "Grok Bot",
    logo: grokBotLogo,
    reach: "internet",
    setup: { _tag: "Steps", steps: ["Send the setup message to one of your Grok Bots."] },
    note: "The connection is shared with all your Grok Bots.",
    docsUrl: "https://docs.x.ai/grok-bot/computer-and-apps",
    handoff: {
      _tag: "Message",
      url: "https://x.ai/bot",
      appUrl: (message) => `grokbot://app/v1/prompt?text=${encodeURIComponent(message)}`,
      message: (mcpUrl) => `Add the MCP server ${mcpUrl} and connect it.`,
    },
  },
  {
    id: "muse",
    name: "Muse",
    logo: museLogo,
    reach: "internet",
    setup: { _tag: "Steps", steps: ["Send the setup message to Muse."] },
    note: null,
    docsUrl: "https://www.meta.com/help/artificial-intelligence/1687253048996149/",
    handoff: {
      _tag: "Message",
      url: "https://muse.ai",
      message: (mcpUrl) => `Create a custom connector for the MCP server ${mcpUrl}.`,
    },
  },
  {
    id: "instinct",
    name: "Instinct",
    logo: instinctLogo,
    reach: "internet",
    setup: {
      _tag: "Steps",
      steps: ["Open Settings, then MCP connections, if your account has it."],
    },
    note: null,
    docsUrl: null,
    handoff: {
      _tag: "Message",
      url: "https://app.instinct.com",
      message: (mcpUrl) => `Connect the MCP server ${mcpUrl}.`,
    },
  },
  {
    id: "openclaw",
    name: "OpenClaw",
    logo: openClawLogo,
    reach: "any",
    setup: {
      _tag: "Commands",
      commands: (mcpUrl) =>
        `openclaw gateway stop\nopenclaw mcp add cocode --url ${mcpUrl} --transport streamable-http --auth oauth\nopenclaw mcp login cocode\nopenclaw gateway start`,
    },
    note: "Run these commands where OpenClaw runs (or add it as Streamable HTTP + OAuth in the Control UI under Plugins). Stop the gateway before changing MCP connections.",
    docsUrl: "https://docs.openclaw.ai/tools/mcp",
  },
  {
    id: "hermes-agent",
    name: "Hermes Agent",
    logo: hermesLogo,
    reach: "any",
    setup: {
      _tag: "Commands",
      commands: (mcpUrl) =>
        `hermes mcp add cocode --url ${mcpUrl} --auth oauth --connect-timeout 315`,
    },
    note: "Run this where Hermes runs. On a remote host, paste the final URL back when asked.",
    docsUrl: "https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp",
  },
  {
    id: "cursor",
    name: "Cursor",
    reach: "any",
    setup: {
      _tag: "ConfigFile",
      file: "mcp.json",
      config: (mcpUrl) => JSON.stringify({ mcpServers: { cocode: { url: mcpUrl } } }, null, 2),
    },
    note: null,
    docsUrl: "https://cursor.com/docs/context/mcp",
  },
  {
    id: "vscode",
    name: "VS Code",
    reach: "any",
    setup: {
      _tag: "ConfigFile",
      file: ".vscode/mcp.json",
      config: (mcpUrl) =>
        JSON.stringify({ servers: { cocode: { type: "http", url: mcpUrl } } }, null, 2),
    },
    note: "VS Code reads the servers key, not mcpServers.",
    docsUrl: "https://code.visualstudio.com/docs/agents/reference/mcp-configuration",
  },
  {
    id: "other",
    name: "Other agents",
    reach: "any",
    setup: {
      _tag: "Steps",
      steps: [
        "Add a remote MCP server over Streamable HTTP with the address below.",
        "Choose OAuth. The agent finds the sign-in settings itself.",
      ],
    },
    note: "Apps that require their own client ID cannot connect.",
    docsUrl: "https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization",
  },
];

export function mcpClientHandoff(guide: McpClientGuide, mcpUrl: string) {
  const { handoff } = guide;
  if (handoff === undefined) return null;
  switch (handoff._tag) {
    case "Open":
      return {
        label: `Open in ${guide.name}`,
        url: handoff.url(mcpUrl),
        appUrl: null,
        copy: null,
      };
    case "CopyUrl":
      return {
        label: `Copy URL and open ${guide.name}`,
        url: handoff.url,
        appUrl: null,
        copy: { text: mcpUrl, title: "URL copied" },
      };
    case "Message": {
      const text = handoff.message(mcpUrl);
      return {
        label: `Copy message and open ${guide.name}`,
        url: handoff.url,
        appUrl: handoff.appUrl?.(text) ?? null,
        copy: { text, title: "Message copied" },
      };
    }
    default:
      return handoff satisfies never;
  }
}

export const MCP_TOKEN_ENV_VAR = "COCODE_TOKEN";
const MCP_TOKEN_HEADERS = { Authorization: `Bearer \${env:${MCP_TOKEN_ENV_VAR}}` };

interface McpTokenSetup {
  readonly id: string;
  readonly name: string;
  readonly setup: McpClientSetup;
}

export const MCP_TOKEN_SETUPS: ReadonlyArray<McpTokenSetup> = [
  {
    id: "claude-code",
    name: "Claude Code",
    setup: {
      _tag: "Commands",
      commands: (mcpUrl) =>
        `claude mcp add --transport http cocode ${mcpUrl} --header "Authorization: Bearer $${MCP_TOKEN_ENV_VAR}"`,
    },
  },
  {
    id: "codex",
    name: "Codex",
    setup: {
      _tag: "ConfigFile",
      file: "~/.codex/config.toml",
      config: (mcpUrl) =>
        `[mcp_servers.cocode]\nurl = ${JSON.stringify(mcpUrl)}\nbearer_token_env_var = "${MCP_TOKEN_ENV_VAR}"`,
    },
  },
  {
    id: "cursor",
    name: "Cursor",
    setup: {
      _tag: "ConfigFile",
      file: "mcp.json",
      config: (mcpUrl) =>
        JSON.stringify(
          { mcpServers: { cocode: { url: mcpUrl, headers: MCP_TOKEN_HEADERS } } },
          null,
          2,
        ),
    },
  },
  {
    id: "vscode",
    name: "VS Code",
    setup: {
      _tag: "ConfigFile",
      file: ".vscode/mcp.json",
      config: (mcpUrl) =>
        JSON.stringify(
          { servers: { cocode: { type: "http", url: mcpUrl, headers: MCP_TOKEN_HEADERS } } },
          null,
          2,
        ),
    },
  },
];
