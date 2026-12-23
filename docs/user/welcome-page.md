# Welcome page

The Welcome page runs on a fresh local installation to help you verify an agent, optionally import existing projects and conversations, and connect the mobile app. You can skip setup and add an agent later.

- Reopen it anytime from **Settings → About → Welcome page → Open**.
- To import more projects later, open **Settings → Projects → Import projects and their threads**. It scans the environment shown there and opens the full project list; pick another environment in Settings to import from it.
- Hosted `code.comonad.co.uk` skips this page and prompts you to sign in to CoCode Connect, install the CLI, and run `cocode connect` on your computer instead.

## Agents

Select **Set up** for Claude Code, Codex, or Antigravity. **Set up all** puts the agents in a queue. CoCode uses compatible installations it finds on the selected computer.

For each missing CLI, review the command and select **Install**. On an older server, open the setup terminal and press Enter to run the command. Select **Sign in** when the provider needs an account. If the browser blocks the sign-in page, select **Copy link**.

Open **Add more agents** for other providers. Select **Browse** for the ACP Registry. Use **Settings → Providers** to add another account or update a CLI.

Click **Start** once at least one agent is ready, or **Start without an agent** to enter the app immediately (checked projects still import).

## Phone

Install the iOS app ([Install CoCode](./install.md#mobile-app)), select **Set up**, and sign in to CoCode Connect on both devices. If CoCode Connect is unavailable or disabled by policy, pair with a code from **Settings → Sharing & access**.

## Projects and conversation import

CoCode scans directories used by Claude Code, Codex, and Pi (turn on Pi under **Add more agents** to include Pi sessions).

- Git repositories active in the last 30 days with at least three conversations are pre-selected (excluding already-added projects). Use **Review all** to customize the selection.
- Your home directory, the system temporary directory, and `Downloads` are never offered on their own. Add one as a project first, for example `cocode project add ~`, and it appears in **Review all** with its conversations.
- Codex chats kept in its scratch folder count toward their Codex project.
- Conversations active in the last 30 days are imported so you can continue them in CoCode.

### Import limits

Conversation import is best-effort:

- Keeps the first user prompt and the most recent visible user/assistant messages (up to 200 messages total), omitting tool activity and attachments.
- Skips malformed/empty sessions, files over 4 GiB, sessions over 32 MiB of kept text/metadata, or sessions with over 100,000 records.
- Each import pass reads up to 100 conversations and 4 GiB per project. Reopen the Welcome page and select the project in **Review all** to continue importing a larger batch; already-imported conversations are skipped.
