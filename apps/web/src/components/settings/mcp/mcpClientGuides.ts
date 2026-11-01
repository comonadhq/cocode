export type McpClientSetup =
  | { readonly _tag: "Commands"; readonly commands: (mcpUrl: string) => string }
  | {
      readonly _tag: "ConfigFile";
      readonly file: string;
      readonly config: (mcpUrl: string) => string;
    }
  | { readonly _tag: "Steps"; readonly steps: ReadonlyArray<string> };

export interface McpClientGuide {
  readonly id: string;
  readonly name: string;
  readonly reach: "any" | "internet";
  readonly setup: McpClientSetup;
  readonly note: string | null;
  readonly docsUrl: string;
}

export const MCP_CLIENT_GUIDES_CHECKED_ON = "31 October 2026";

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
    reach: "internet",
    setup: {
      _tag: "Steps",
      steps: [
        "In ChatGPT, create an app with a custom MCP server.",
        "Set the server URL to the address below.",
        "Choose OAuth for authentication.",
        "Create the app, then approve the sign-in page that opens.",
      ],
    },
    note: null,
    docsUrl: "https://developers.openai.com/apps-sdk/deploy/connect-chatgpt",
  },
  {
    id: "claude",
    name: "Claude on the web, desktop and mobile",
    reach: "internet",
    setup: {
      _tag: "Steps",
      steps: [
        "In Claude, add a custom connector.",
        "Set the URL to the address below.",
        "Approve the sign-in page that opens.",
      ],
    },
    note: "Claude connects from Anthropic's cloud, not from your device.",
    docsUrl:
      "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp",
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
    note: "This server speaks MCP version 2025-06-18 only.",
    docsUrl: "https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization",
  },
];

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
