import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it } from "vite-plus/test";

import {
  DEFAULT_WORKFLOW_SECRETS_POLICY,
  findWorkflowSecretViolations,
} from "./workflow-secrets-check.mjs";

const REPO_ROOT = NodePath.resolve(import.meta.dirname, "..");
const SCRIPT_PATH = NodePath.join(REPO_ROOT, "scripts/workflow-secrets-check.mjs");
const WORKFLOW = ".github/workflows/test.yml";
const CALLEE = ".github/workflows/callee.yml";
const ACTION = ".github/actions/custom/action.yml";

const summarize = (violations) =>
  violations.map(({ path, line, job, rule }) => ({ path, line, job, rule }));

const VALID_CALLEE = {
  path: CALLEE,
  text: [
    "on:",
    "  workflow_call:",
    "jobs:",
    "  deploy:",
    "    runs-on: ubuntu-latest",
    "    environment:",
    "      name: production",
    "    steps:",
    "      - run: echo ok",
    "        env:",
    "          API_KEY: ${{ secrets.API_KEY }}",
  ].join("\n"),
};

it.each([
  [
    "allows environment-bound custom secrets and vars, GITHUB_TOKEN on untrusted triggers, and non-root vars",
    [
      {
        path: WORKFLOW,
        text: [
          "on: pull_request",
          "jobs:",
          "  ci:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      # ${{ secrets.COMMENTED_OUT }}",
          "      - run: echo ${{ steps.vars.outputs.ok }}",
          "        env:",
          "          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}",
          "          ALT_TOKEN: ${{ secrets['GITHUB_TOKEN'] }}",
        ].join("\n"),
      },
      {
        path: ".github/workflows/deploy.yml",
        text: [
          "on: push",
          "jobs:",
          "  web:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ok",
          "        env:",
          "          TOKEN: ${{ secrets.DEPLOY_TOKEN }}",
          "          HOST: ${{ vars.DEPLOY_HOST }}",
          "  ios:",
          "    runs-on: ubuntu-latest",
          "    environment:",
          "      name: testflight",
          "    steps:",
          "      - run: echo ok",
          "        env:",
          "          EXPO_TOKEN: ${{ secrets.EXPO_TOKEN }}",
        ].join("\n"),
      },
    ],
    [],
  ],
  [
    "rejects any secret or var in a composite action including GITHUB_TOKEN",
    [
      {
        path: ACTION,
        text: [
          "name: Custom",
          "runs:",
          "  using: composite",
          "  steps:",
          "    - shell: bash",
          "      env:",
          "        TOKEN: ${{ secrets.GITHUB_TOKEN }}",
          '        HOST: ${{ vars["API_HOST"] }}',
          "      run: echo ok",
        ].join("\n"),
      },
    ],
    [
      { path: ACTION, line: 7, job: null, rule: "composite-action-secret-or-var" },
      { path: ACTION, line: 8, job: null, rule: "composite-action-secret-or-var" },
    ],
  ],
  [
    "rejects top-level custom secrets and vars outside jobs",
    [
      {
        path: WORKFLOW,
        text: [
          "on: push",
          "env:",
          "  TOKEN: ${{ secrets.TOP_SECRET }}",
          "concurrency:",
          "  group: ${{ vars.DEPLOY_GROUP }}",
          "jobs:",
          "  noop:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: echo ok",
        ].join("\n"),
      },
    ],
    [
      { path: WORKFLOW, line: 3, job: null, rule: "top-level-secret-or-var" },
      { path: WORKFLOW, line: 5, job: null, rule: "top-level-secret-or-var" },
    ],
  ],
  [
    "rejects on.workflow_call.secrets while ignoring an input named secrets",
    [
      {
        path: WORKFLOW,
        text: [
          "on:",
          "  workflow_call:",
          "    inputs:",
          "      secrets:",
          "        type: string",
          "    secrets:",
          "      NPM_TOKEN:",
          "        required: true",
          "jobs:",
          "  build:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ok",
        ].join("\n"),
      },
    ],
    [{ path: WORKFLOW, line: 6, job: null, rule: "workflow-call-secrets" }],
  ],
  [
    "rejects explicit caller secrets mapping",
    [
      {
        path: WORKFLOW,
        text: [
          "on: push",
          "jobs:",
          "  call:",
          "    uses: ./.github/workflows/callee.yml",
          "    secrets:",
          "      API_KEY: ${{ secrets.API_KEY }}",
        ].join("\n"),
      },
      VALID_CALLEE,
    ],
    [{ path: WORKFLOW, line: 5, job: "call", rule: "caller-secrets-block" }],
  ],
  [
    "rejects custom secrets under scalar issues trigger",
    [
      {
        path: WORKFLOW,
        text: [
          "on: issues",
          "jobs:",
          "  triage:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ok",
          "        env:",
          "          TOKEN: ${{ secrets.TRIAGE_TOKEN }}",
        ].join("\n"),
      },
    ],
    [{ path: WORKFLOW, line: 9, job: "triage", rule: "untrusted-trigger-secret-or-var" }],
  ],
  [
    "rejects custom vars under inline array discussion_comment trigger",
    [
      {
        path: WORKFLOW,
        text: [
          "on: [push, discussion_comment]",
          "jobs:",
          "  respond:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ok",
          "        env:",
          '          HOST: ${{ vars["RELAY_HOST"] }}',
        ].join("\n"),
      },
    ],
    [{ path: WORKFLOW, line: 9, job: "respond", rule: "untrusted-trigger-secret-or-var" }],
  ],
  [
    "rejects case-insensitive toJSON(secrets) under indented pull_request_target map",
    [
      {
        path: WORKFLOW,
        text: [
          "on:",
          "  pull_request_target:",
          "    types: [opened]",
          "jobs:",
          "  dump:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ok",
          "        env:",
          "          ALL: ${{ tojson(secrets) }}",
          "          FALLBACK: ${{ toJSON(secrets || fromJSON('{}')) }}",
          "          GROUPED: ${{ (vars)['API_HOST'] }}",
        ].join("\n"),
      },
    ],
    [
      { path: WORKFLOW, line: 11, job: "dump", rule: "untrusted-trigger-secret-or-var" },
      { path: WORKFLOW, line: 12, job: "dump", rule: "untrusted-trigger-secret-or-var" },
      { path: WORKFLOW, line: 13, job: "dump", rule: "untrusted-trigger-secret-or-var" },
    ],
  ],
  [
    "rejects custom secrets under pull_request_review and pull_request_review_comment triggers",
    [
      {
        path: WORKFLOW,
        text: [
          "on: pull_request_review",
          "jobs:",
          "  review:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ${{ secrets.API_KEY }}",
        ].join("\n"),
      },
      {
        path: ".github/workflows/review-comment.yml",
        text: [
          "on: pull_request_review_comment",
          "jobs:",
          "  comment:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ${{ vars.API_HOST }}",
        ].join("\n"),
      },
    ],
    [
      {
        path: ".github/workflows/review-comment.yml",
        line: 7,
        job: "comment",
        rule: "untrusted-trigger-secret-or-var",
      },
      { path: WORKFLOW, line: 7, job: "review", rule: "untrusted-trigger-secret-or-var" },
    ],
  ],
  [
    "rejects zero-indent sequence triggers and next-line flow mapping triggers",
    [
      {
        path: WORKFLOW,
        text: [
          "on:",
          "- pull_request",
          "jobs:",
          "  zero_indent:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ${{ secrets.API_KEY }}",
        ].join("\n"),
      },
      {
        path: ".github/workflows/next-line-flow.yml",
        text: [
          "on:",
          "  { pull_request: {}, workflow_call: { secrets: { K: {} } } }",
          "jobs:",
          "  flow_job:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ${{ vars.API_HOST }}",
        ].join("\n"),
      },
    ],
    [
      {
        path: ".github/workflows/next-line-flow.yml",
        line: 2,
        job: null,
        rule: "workflow-call-secrets",
      },
      {
        path: ".github/workflows/next-line-flow.yml",
        line: 8,
        job: "flow_job",
        rule: "untrusted-trigger-secret-or-var",
      },
      { path: WORKFLOW, line: 8, job: "zero_indent", rule: "untrusted-trigger-secret-or-var" },
    ],
  ],
  [
    "rejects wildcard secrets.* and vars.* references outside an allowed environment",
    [
      {
        path: WORKFLOW,
        text: [
          "on: push",
          "jobs:",
          "  wild_secrets:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: echo ${{ join(secrets.*, ',') }}",
          "  wild_vars:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: echo ${{ join(vars.*, ',') }}",
        ].join("\n"),
      },
    ],
    [
      { path: WORKFLOW, line: 6, job: "wild_secrets", rule: "missing-environment" },
      { path: WORKFLOW, line: 10, job: "wild_vars", rule: "missing-environment" },
    ],
  ],
  [
    "rejects YAML anchors, aliases, tags, and merge keys in workflows and composite actions",
    [
      {
        path: WORKFLOW,
        text: [
          "on: &events [pull_request_target, workflow_dispatch]",
          "jobs:",
          "  deploy:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ${{ secrets.DEPLOY_TOKEN }}",
        ].join("\n"),
      },
      {
        path: ".github/workflows/alias-and-merge.yml",
        text: [
          "on: !!seq [push]",
          "jobs:",
          "  deploy:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ok",
          "        env:",
          "          <<: *shared_env",
        ].join("\n"),
      },
      {
        path: ".github/workflows/explicit-and-flow.yml",
        text: [
          "? on",
          ": pull_request_target",
          'jobs: { deploy: { runs-on: ubuntu-latest, environment: production, steps: [{ run: "echo ${{ secrets.DEPLOY_TOKEN }}" }] } }',
        ].join("\n"),
      },
      {
        path: ACTION,
        text: [
          "name: Custom",
          "runs:",
          "  using: composite",
          "  steps:",
          "    - run: echo ok",
          "      env: *shared_env",
        ].join("\n"),
      },
    ],
    [
      { path: ACTION, line: 6, job: null, rule: "unsupported-yaml-feature" },
      {
        path: ".github/workflows/alias-and-merge.yml",
        line: 1,
        job: null,
        rule: "unsupported-yaml-feature",
      },
      {
        path: ".github/workflows/alias-and-merge.yml",
        line: 9,
        job: "deploy",
        rule: "unsupported-yaml-feature",
      },
      {
        path: ".github/workflows/explicit-and-flow.yml",
        line: 3,
        job: "deploy",
        rule: "untrusted-trigger-secret-or-var",
      },
      { path: WORKFLOW, line: 1, job: null, rule: "unsupported-yaml-feature" },
      { path: WORKFLOW, line: 7, job: "deploy", rule: "untrusted-trigger-secret-or-var" },
    ],
  ],
  [
    "rejects invalid YAML syntax, duplicate mapping keys, and YAML directives fail-closed",
    [
      {
        path: WORKFLOW,
        text: [
          "%YAML 1.1",
          "---",
          "on: push",
          "on: push",
          "jobs:",
          "  ok:",
          "    runs-on: ubuntu-latest",
        ].join("\n"),
      },
    ],
    [
      { path: WORKFLOW, line: 1, job: null, rule: "unsupported-yaml-feature" },
      { path: WORKFLOW, line: 4, job: null, rule: "invalid-yaml" },
    ],
  ],
  [
    "decodes escaped quoted YAML mapping keys before classifying triggers and policy fields",
    [
      {
        path: WORKFLOW,
        text: [
          '"\\u006fn": pull_request_target',
          "jobs:",
          "  deploy:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ${{ secrets.DEPLOY_TOKEN }}",
        ].join("\n"),
      },
      {
        path: ".github/workflows/escaped-flow-key.yml",
        text: [
          'on: {"\\u0070ull_request_target": {}}',
          "jobs:",
          "  deploy:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ${{ secrets.DEPLOY_TOKEN }}",
        ].join("\n"),
      },
    ],
    [
      {
        path: ".github/workflows/escaped-flow-key.yml",
        line: 7,
        job: "deploy",
        rule: "untrusted-trigger-secret-or-var",
      },
      { path: WORKFLOW, line: 7, job: "deploy", rule: "untrusted-trigger-secret-or-var" },
    ],
  ],
  [
    "rejects disallowed and dynamic job environments",
    [
      {
        path: WORKFLOW,
        text: [
          "on: push",
          "jobs:",
          "  staging_job:",
          "    runs-on: ubuntu-latest",
          "    environment: staging",
          "    steps:",
          "      - run: echo ok",
          "  dynamic_job:",
          "    runs-on: ubuntu-latest",
          "    environment:",
          "      name: ${{ inputs.target_env }}",
          "    steps:",
          "      - run: echo ok",
        ].join("\n"),
      },
    ],
    [
      { path: WORKFLOW, line: 5, job: "staging_job", rule: "disallowed-environment" },
      { path: WORKFLOW, line: 11, job: "dynamic_job", rule: "disallowed-environment" },
    ],
  ],
  [
    "rejects non-caller jobs reading bracket secrets, bracket vars, or toJSON(vars) without an environment",
    [
      {
        path: WORKFLOW,
        text: [
          "on: push",
          "jobs:",
          "  unguarded_secret:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: echo ok",
          "        env:",
          "          KEY: ${{ secrets['API_KEY'] }}",
          "  unguarded_var:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: echo ok",
          "        env:",
          '          HOST: ${{ vars["API_HOST"] }}',
          "  unguarded_dump:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: echo ok",
          "        env:",
          "          ALL: ${{ toJSON(vars) }}",
        ].join("\n"),
      },
    ],
    [
      { path: WORKFLOW, line: 8, job: "unguarded_secret", rule: "missing-environment" },
      { path: WORKFLOW, line: 14, job: "unguarded_var", rule: "missing-environment" },
      { path: WORKFLOW, line: 20, job: "unguarded_dump", rule: "missing-environment" },
    ],
  ],
])("[control:workflow-secrets-boundary] %s", (_label, files, expected) => {
  NodeAssert.deepEqual(summarize(findWorkflowSecretViolations(files)), expected);
});

it.each([
  [
    "multiline template expression in env",
    [
      "on: push",
      "jobs:",
      "  deploy:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: echo ok",
      "        env:",
      "          TOKEN: ${{",
      "            secrets.DEPLOY_KEY",
      "            }}",
    ].join("\n"),
    [{ path: WORKFLOW, line: 9, job: "deploy", rule: "missing-environment" }],
  ],
  [
    "multiline template expression inside a block scalar including shell comments",
    [
      "on: push",
      "jobs:",
      "  deploy:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: |",
      "          # ${{",
      "            vars.DEPLOY_HOST",
      "          }}",
    ].join("\n"),
    [{ path: WORKFLOW, line: 8, job: "deploy", rule: "missing-environment" }],
  ],
  [
    "multiline folded block if expression without template braces",
    [
      "on: push",
      "jobs:",
      "  deploy:",
      "    runs-on: ubuntu-latest",
      "    if: >-",
      "      github.ref == 'refs/heads/main' &&",
      "      secrets.RELEASE_GATE != ''",
      "    steps:",
      "      - run: echo ok",
    ].join("\n"),
    [{ path: WORKFLOW, line: 7, job: "deploy", rule: "missing-environment" }],
  ],
  [
    "plain multiline step if expression without template braces",
    [
      "on: push",
      "jobs:",
      "  deploy:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - if:",
      "          github.ref == 'refs/heads/main' &&",
      "          vars.ENABLE_DEPLOY == 'true'",
      "        run: echo ok",
    ].join("\n"),
    [{ path: WORKFLOW, line: 8, job: "deploy", rule: "missing-environment" }],
  ],
  [
    "comment outside block scalars does not trigger violations",
    [
      "on: push",
      "jobs:",
      "  deploy:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Check # ${{ secrets.NOT_REAL }}",
      "        if: github.ref == 'refs/heads/main' # vars.ALSO_NOT_REAL",
      "        run: echo ok",
    ].join("\n"),
    [],
  ],
  [
    "single-quoted YAML expression with escaped braces and double-quoted unicode escape",
    [
      "on: push",
      "jobs:",
      "  single_quoted:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - env:",
      "          A: '${{ format(''{0}}}'', secrets.API_KEY) }}'",
      "        run: echo ok",
      "  double_quoted:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - env:",
      '          B: "${{ \\u0073ecrets.API_KEY }}"',
      "        run: echo ok",
    ].join("\n"),
    [
      { path: WORKFLOW, line: 7, job: "single_quoted", rule: "missing-environment" },
      { path: WORKFLOW, line: 13, job: "double_quoted", rule: "missing-environment" },
    ],
  ],
  [
    "sibling if key at mapping indent after a compact sequence block scalar",
    [
      "on: push",
      "jobs:",
      "  deploy:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: |",
      "          echo ok",
      "        if: secrets.API_KEY != ''",
    ].join("\n"),
    [{ path: WORKFLOW, line: 8, job: "deploy", rule: "missing-environment" }],
  ],
  [
    "multiline quoted scalar with leading hash continuation line",
    [
      "on: pull_request_target",
      "jobs:",
      "  deploy:",
      "    runs-on: ubuntu-latest",
      "    environment: production",
      "    steps:",
      "      - run: echo ok",
      "        env:",
      '          A: "line1',
      '            # ${{ secrets.DEPLOY_TOKEN }}"',
    ].join("\n"),
    [{ path: WORKFLOW, line: 10, job: "deploy", rule: "untrusted-trigger-secret-or-var" }],
  ],
  [
    "block-scalar item inside a trigger sequence",
    [
      "on:",
      "  - >-",
      "    pull_request_target",
      "jobs:",
      "  deploy:",
      "    runs-on: ubuntu-latest",
      "    environment: production",
      "    steps:",
      "      - run: echo ${{ secrets.DEPLOY_TOKEN }}",
    ].join("\n"),
    [{ path: WORKFLOW, line: 9, job: "deploy", rule: "untrusted-trigger-secret-or-var" }],
  ],
  [
    "flow-style step mapping after a standalone sequence dash",
    [
      "on: push",
      "jobs:",
      "  deploy:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      -",
      "        { if: \"vars.FLAG != ''\", run: echo ok }",
    ].join("\n"),
    [{ path: WORKFLOW, line: 7, job: "deploy", rule: "missing-environment" }],
  ],
])("scans %s", (_label, text, expected) => {
  NodeAssert.deepEqual(
    summarize(findWorkflowSecretViolations([{ path: WORKFLOW, text }])),
    expected,
  );
});

it.each([
  [
    "allows secrets: inherit for a trusted workflow calling a local environment-bound callee",
    [
      {
        path: WORKFLOW,
        text: [
          "on: push",
          "jobs:",
          "  call:",
          "    uses: ./.github/workflows/callee.yml",
          "    secrets: inherit",
        ].join("\n"),
      },
      VALID_CALLEE,
    ],
    [],
  ],
  [
    "rejects secrets: inherit against a remote workflow",
    [
      {
        path: WORKFLOW,
        text: [
          "on: push",
          "jobs:",
          "  call:",
          "    uses: org/repo/.github/workflows/deploy.yml@d23441a48e516b6c34aea4fa41551a30e30af803",
          "    secrets: inherit",
        ].join("\n"),
      },
    ],
    [{ path: WORKFLOW, line: 5, job: "call", rule: "caller-secrets-block" }],
  ],
  [
    "rejects secrets: inherit when the local callee is absent from files",
    [
      {
        path: WORKFLOW,
        text: [
          "on: push",
          "jobs:",
          "  call:",
          "    uses: ./.github/workflows/missing.yml",
          "    secrets: inherit",
        ].join("\n"),
      },
    ],
    [{ path: WORKFLOW, line: 5, job: "call", rule: "caller-secrets-block" }],
  ],
  [
    "rejects secrets: inherit when the local callee has no allowed environment job",
    [
      {
        path: WORKFLOW,
        text: [
          "on: push",
          "jobs:",
          "  call:",
          "    uses: ./.github/workflows/callee.yml",
          "    secrets: inherit",
        ].join("\n"),
      },
      {
        path: CALLEE,
        text: [
          "on: workflow_call",
          "jobs:",
          "  build:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: echo ok",
        ].join("\n"),
      },
    ],
    [{ path: WORKFLOW, line: 5, job: "call", rule: "caller-secrets-block" }],
  ],
  [
    "rejects secrets: inherit when the local callee violates workflow-call-secrets",
    [
      {
        path: WORKFLOW,
        text: [
          "on: push",
          "jobs:",
          "  call:",
          "    uses: ./.github/workflows/callee.yml",
          "    secrets: inherit",
        ].join("\n"),
      },
      {
        path: CALLEE,
        text: [
          "on:",
          "  workflow_call:",
          "    secrets:",
          "      API_KEY:",
          "        required: true",
          "jobs:",
          "  deploy:",
          "    runs-on: ubuntu-latest",
          "    environment: production",
          "    steps:",
          "      - run: echo ok",
        ].join("\n"),
      },
    ],
    [
      { path: CALLEE, line: 3, job: null, rule: "workflow-call-secrets" },
      { path: WORKFLOW, line: 5, job: "call", rule: "caller-secrets-block" },
    ],
  ],
  [
    "rejects secrets: inherit on an untrusted trigger even with a valid local callee",
    [
      {
        path: WORKFLOW,
        text: [
          "on: pull_request",
          "jobs:",
          "  call:",
          "    uses: ./.github/workflows/callee.yml",
          "    secrets: inherit",
        ].join("\n"),
      },
      VALID_CALLEE,
    ],
    [{ path: WORKFLOW, line: 5, job: "call", rule: "untrusted-trigger-secret-or-var" }],
  ],
  [
    "rejects an untrusted trigger calling a local callee without secrets when the callee reads custom secrets or vars",
    [
      {
        path: WORKFLOW,
        text: [
          "on: pull_request",
          "jobs:",
          "  call:",
          "    uses: ./.github/workflows/callee.yml",
        ].join("\n"),
      },
      VALID_CALLEE,
    ],
    [{ path: WORKFLOW, line: 4, job: "call", rule: "untrusted-trigger-secret-or-var" }],
  ],
  [
    "allows an untrusted trigger calling a local callee without secrets when the callee only uses GITHUB_TOKEN",
    [
      {
        path: WORKFLOW,
        text: [
          "on: pull_request",
          "jobs:",
          "  call:",
          "    uses: ./.github/workflows/callee.yml",
        ].join("\n"),
      },
      {
        path: CALLEE,
        text: [
          "on: workflow_call",
          "jobs:",
          "  lint:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: echo ok",
          "        env:",
          "          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}",
        ].join("\n"),
      },
    ],
    [],
  ],
])("handles reusable workflow caller: %s", (_label, files, expected) => {
  NodeAssert.deepEqual(summarize(findWorkflowSecretViolations(files)), expected);
});

it("respects custom policy allowedEnvironments and allowedSecrets overrides", () => {
  const customPolicy = {
    ...DEFAULT_WORKFLOW_SECRETS_POLICY,
    allowedEnvironments: ["staging"],
    allowedSecrets: ["CUSTOM_TOKEN"],
  };
  const files = [
    {
      path: WORKFLOW,
      text: [
        "on: push",
        "jobs:",
        "  deploy:",
        "    runs-on: ubuntu-latest",
        "    environment: staging",
        "    steps:",
        "      - run: echo ok",
        "        env:",
        "          KEY: ${{ secrets.DEPLOY_KEY }}",
        "  token_only:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: echo ok",
        "        env:",
        "          TOK: ${{ secrets.CUSTOM_TOKEN }}",
      ].join("\n"),
    },
  ];
  NodeAssert.deepEqual(findWorkflowSecretViolations(files, customPolicy), []);
});

it("CLI exits 0 on clean fixture and 1 with formatted diagnostics on violations", () => {
  const fixture = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "workflow-secrets-"));
  try {
    NodeFS.mkdirSync(NodePath.join(fixture, ".github/workflows"), { recursive: true });
    NodeFS.mkdirSync(NodePath.join(fixture, ".github/actions/setup"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(fixture, ".github/workflows/release.yml"),
      [
        "on: push",
        "jobs:",
        "  call:",
        "    uses: ./.github/workflows/callee.yml",
        "    secrets: inherit",
      ].join("\n"),
    );
    NodeFS.writeFileSync(NodePath.join(fixture, CALLEE), VALID_CALLEE.text);
    NodeFS.writeFileSync(
      NodePath.join(fixture, ".github/actions/setup/action.yml"),
      ["name: Setup", "runs:", "  using: composite", "  steps:", "    - run: echo ok"].join("\n"),
    );

    const cleanRun = NodeChildProcess.spawnSync(process.execPath, [SCRIPT_PATH, fixture], {
      encoding: "utf8",
    });
    NodeAssert.deepEqual(
      { status: cleanRun.status, stdout: cleanRun.stdout, stderr: cleanRun.stderr },
      { status: 0, stdout: "workflow-secrets-check: clean\n", stderr: "" },
    );

    NodeFS.writeFileSync(
      NodePath.join(fixture, ".github/actions/setup/action.yml"),
      [
        "name: Setup",
        "runs:",
        "  using: composite",
        "  steps:",
        "    - run: echo ${{ secrets.GITHUB_TOKEN }}",
      ].join("\n"),
    );
    NodeFS.writeFileSync(
      NodePath.join(fixture, ".github/workflows/bad.yml"),
      [
        "on: push",
        "jobs:",
        "  leak:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: echo ${{ vars.API_HOST }}",
      ].join("\n"),
    );

    const dirtyRun = NodeChildProcess.spawnSync(process.execPath, [SCRIPT_PATH, fixture], {
      encoding: "utf8",
    });
    NodeAssert.deepEqual(
      { status: dirtyRun.status, stdout: dirtyRun.stdout, stderr: dirtyRun.stderr },
      {
        status: 1,
        stdout: "",
        stderr:
          "workflow-secrets-check: 2 violation(s)\n" +
          ".github/actions/setup/action.yml:5: [composite-action-secret-or-var] <top-level>: composite action references secrets.GITHUB_TOKEN; pass explicit inputs instead\n" +
          ".github/workflows/bad.yml:6: [missing-environment] leak: references vars.API_HOST without an allowed environment\n",
      },
    );
  } finally {
    NodeFS.rmSync(fixture, { recursive: true, force: true });
  }
});
