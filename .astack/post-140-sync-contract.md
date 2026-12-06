# Upstream fixes after PR 140

The selected snapshot includes the audited range through `8623a6c9c6`. Keep the fork exclusions and the repaired workflow restart test. Run Knip in CI and in the changed-file checks. [criterion:POST-140-SELECTION]

The artifact relation uses `findTrackingViolations` to compare selected repository files with the excluded vendor list. It compares violations by value.
The migration relation uses `migrationManifest` and `makeMigrationLoader` to preserve installed operations. Register the receipt index drop at 131 and the tool image cleanup at 132. Preserve the preview path and image metadata while removing bytes from stored tool output. [criterion:POST-140-SQLITE]

Use the instance sign-in for Antigravity subscription quotas. An instance without a sign-in must show that state without starting a quota subprocess. Read older conversation databases for matching enabled instances with usage access. [criterion:POST-140-QUOTA]

Reuse a shell cursor when the available change log covers the gap. If the log cannot cover the cursor, request the snapshot. Advance to the covered sequence even when replay filters out rows. [criterion:POST-140-SHELL]

Reopen a remembered native chat by its exact environment and thread identity. [criterion:POST-140-MOBILE]

Use a reachable environment for the initial connection when another environment is often offline. Keep saved connections available for explicit selection. [criterion:POST-140-ONLINE]

User steering cancels pending secret requests in the affected run. Narrow projection reads without changing thread or project authority. [criterion:POST-140-SERVER]

Send the next queued message with the composer shortcut in its active context. Preserve the existing permission checks for client actions. [criterion:POST-140-WEB]

Group MCP servers by stored sign-in state for the selected environment or project. Display the groups under the existing provider management permission. [criterion:POST-140-MCP]

Measure received and transmitted bytes per scenario. Apply the scenario and weighted composite ceilings to both transport modes. [criterion:POST-140-WIRE]

A verified account can approve a pending host request addressed to it. Only the host that holds the request key can claim it. A successful claim consumes the approval. Turning off Connect with `--no-connect` withdraws a pending request. [criterion:POST-140-HOST-REQUEST]

Add discoverable machines on the signed-in account. An explicit removal persists on the device until the account session ends or the user restores the machine. [criterion:POST-140-ACCOUNT-CONNECTIONS]

The environment owns its display name. Clients update its label from the current server descriptor without reconnecting or changing its identity. [criterion:POST-140-ENVIRONMENT-RENAME]

Mobile Home can group active threads into project folders. Keep the open thread visible when the user collapses its folder. [criterion:POST-140-PROJECT-FOLDERS]

Return a confirmed missing thread route to Home. Preserve multiline prompt indentation and thread link titles in the composer and timeline. [criterion:POST-140-THREAD-CONTENT]

Reuse encoded immutable rows while preserving the saved cache format. Start the desktop window without waiting for shortcut setup, and serve early shortcut reads after setup. Bring the selected sidebar row into view when the mobile sheet opens. [criterion:POST-140-PERFORMANCE]
