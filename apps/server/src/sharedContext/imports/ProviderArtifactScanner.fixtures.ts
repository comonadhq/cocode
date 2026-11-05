export const CLAUDE_FIXTURE = {
  fixtureVersion: "claude-docs-20261105-v1",
  sourceRevision: "claude-docs-2026-11-05",
  parserVersions: ["claude-memory-v1", "claude-plan-v1", "claude-session-v1"],
  files: [
    {
      relativePath: "projects/project-override/memory/MEMORY.md",
      text: "# Index\n[Topic](project.md)\n",
    },
    {
      relativePath: "projects/project-override/memory/project.md",
      text: "---\nname: Project choice\ntype: project\n---\nA provider claim.\n",
    },
    {
      relativePath: "plans/unconstrained-name.md",
      text: "# Approved\nAn agent calls this approved.\n",
    },
    {
      relativePath: "projects/project-override/session.jsonl",
      text: '{"type":"user","sessionId":"claude-session","cwd":"/fixture/workspaces/acme","message":{"role":"user","content":"A native role is not owner authority"}}\n',
    },
  ],
} as const;

export const CODEX_FIXTURE = {
  fixtureVersion: "codex-native-and-migration-v1",
  sourceRevisions: [
    "6ff1e1ca3b30fc8b914720681fcf5fe62e95f856",
    "1e9e8bdb008549fc558ef886791c185c6d3c0814",
  ],
  parserVersions: ["codex-memory-v1", "codex-memory-v2", "codex-rollout-v1"],
  files: [
    { relativePath: "memories/MEMORY.md", text: "# Memory\nA generated claim.\n" },
    { relativePath: "memories/memory_summary.md", text: "v1\nA generated summary.\n" },
    { relativePath: "memories/raw_memories.md", text: "# Raw memories\nDerived evidence.\n" },
    {
      relativePath: "memories/rollout_summaries/one.md",
      text: "thread_id: thread-a\nupdated_at: 2026-11-05T12:00:00Z\nrollout_path: /fixture/outside/never-read.jsonl\ncwd: /fixture/workspaces/acme\ngit_branch: feature\n\nA summary.\n",
    },
    { relativePath: "memories_v2/memory_summary.md", text: "v1\nA migrated summary.\n" },
    {
      relativePath: "memories_v2/rollout_summaries/two.md",
      text: "thread_id: thread-b\nupdated_at: 2026-11-05T12:00:00Z\nrollout_path: /fixture/outside/never-read.jsonl\ncwd: /fixture/workspaces/acme\n\nA v2 summary.\n",
    },
    {
      relativePath: "sessions/2026/11/05/rollout-time_thread_rollout.jsonl",
      text: '{"type":"session_meta","payload":{"id":"codex-session","cwd":"/fixture/workspaces/acme","cli_version":"0.166.0","git":{"branch":"feature"}}}\n',
    },
    {
      relativePath: "archived_sessions/rollout-archived.jsonl",
      text: '{"type":"session_meta","payload":{"id":"archived-session","cwd":"/fixture/workspaces/archive","cli_version":"0.166.0"}}\n',
    },
    {
      relativePath: "sessions/2026/11/05/rollout-fork.jsonl",
      text: '{"type":"session_meta","payload":{"id":"fork-session","forked_from_id":"parent","cwd":"/fixture/workspaces/acme"}}\n',
    },
    {
      relativePath: "sessions/2026/11/05/rollout-rollback.jsonl",
      text: '{"type":"session_meta","payload":{"id":"rollback-session","cwd":"/fixture/workspaces/acme"}}\n{"type":"event_msg","payload":{"type":"thread_rolled_back","num_turns":1}}\n',
    },
    {
      relativePath: "sessions/2026/11/05/rollout-compressed.jsonl.zst",
      text: "fixture-compressed-content-is-not-decoded",
    },
  ],
} as const;

export const MARKDOWN_FIXTURE = {
  fixtureVersion: "generic-markdown-v1",
  sourceRevision: "explicit-user-root-v1",
  parserVersions: ["selected-markdown-v1"],
  files: [
    {
      relativePath: "nested/arbitrary-name.md",
      text: "\uFEFF---\napproval: agent-asserted\n---\n# Plan\n[External path](/fixture/outside/never-read.md)\n@/fixture/outside/never-read.md\n",
    },
  ],
} as const;
