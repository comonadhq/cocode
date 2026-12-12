import { describe, expect, it } from "vite-plus/test";

import {
  commandDisplayText,
  commandHighlightLanguage,
  commandProgramName,
} from "./commandLabel.ts";

describe("commandProgramName", () => {
  it.each([
    ["/bin/bash --rcfile /tmp/config -c 'git status'", "git"],
    ['bash -lc -- "printf ok"', "printf"],
    ['bash -euo pipefail -c "ls -la"', "ls"],
    ["zsh -ofunctionargzero -c 'echo hi'", "echo"],
    ["zsh -O -c 'git status'", "git"],
    ["zsh --emulate sh -c 'git status'", "git"],
    ["bash -O extglob -c 'git status'", "git"],
    ['bash +x +o history -c "ls -la"', "ls"],
    // fish runs `--` itself as the script; "printf ok" is a positional argument
    ['fish -c -- "printf ok"', "--"],
    ["fish -C 'set -x CI 1' -c 'git status'", "git"],
    ["fish -dcomplete -lc 'git status'", "git"],
    ["fish --debug-output fish.log -c 'git status'", "git"],
    ["zsh -lc 'CI=1 env -u DEBUG sudo -u root vp test run'", "vp"],
    ['"C:\\Program Files\\Git\\bin\\bash.exe" -lc "git status"', "git"],
    // regression: #9371 a multiline script whose later line re-quotes must still label its first program
    ["/bin/zsh -lc 'git status\nsed -n '\"'1,20p' apps/web/src/components/DiffPanel.tsx\"", "git"],
    ["bash -c $'ls\\nnpm test'", "ls"],
    ["bash -c $'\\x6e\\160m test'", "npm"],
    ['powershell -NoP -exec bypass -c "git status"', "git"],
    ["cmd /c env FOO=1 git status", "git"],
    ['powershell -Command ".venv\\Scripts\\python.exe -m pytest"', "python.exe"],
    ['cmd /c "node_modules\\.bin\\vitest run"', "vitest"],
    ["cmd /c node_modules\\.bin\\vitest.cmd run", "vitest.cmd"],
    ["pwsh -c .venv\\Scripts\\python.exe -m pytest", "python.exe"],
    ["cmd /c git\\ status", "git"],
    ['cmd /s /c ""C:\\Program Files\\Git\\cmd\\git.exe" status"', "git.exe"],
    ['cmd /c"npm test"', "npm"],
    ["cmd.exe /s /Kgit status", "git"],
    ['cmd /c""C:\\Program Files\\Git\\cmd\\git.exe" status"', "git.exe"],
    ['cmd /c "C:\\Python312\\python scripts\\build.bat"', "python"],
    ["my\\tool --version", "mytool"],
    ["cmd /c bash -lc 'git status'", "git"],
    ["pwsh -NoProfile -Command Start-Process -FilePath git", "git"],
    ['powershell -Command "git;pwd" > out.txt', "git"],
    ['cmd /c "git&&npm test" 2>&1', "git"],
    ["pwsh -Command '& Get-Date; Get-Location'", "Get-Date"],
    ["pwsh -Command '& git|Out-Null'", "git"],
    ["pwsh -Command '& “./build;release.ps1”'", "build;release.ps1”"],
  ])("unwraps shell scripts without executing them: %s", (command, program) => {
    expect(commandProgramName(command)).toBe(program);
  });

  it.each([
    ["sudo -u root pnpm test", "pnpm"],
    ['&"C:\\Program Files\\Git\\cmd\\git.exe" status', "git.exe"],
    ["&'C:\\tools\\run.exe' -Release", "run.exe"],
    ["&'C:\\tools\\my`tool.exe'", "my`tool.exe"],
    ['&"C:\\tools\\my` tool.exe"', "my tool.exe"],
    ["&>build.log npm test", "npm"],
    ["zsh script.sh -c 'git status'", "zsh"],
    ["zsh -onoclobber run.sh", "zsh"],
    ["my-shell -c 'git status'", "my-shell"],
    ["$HOME/.bun/bin/bun test", "bun"],
  ])("preserves ordinary programs and actual shell launches: %s", (command, program) => {
    expect(commandProgramName(command)).toBe(program);
  });

  it.each([
    "if test -f package.json; then vp test; fi",
    "[[ -f package.json ]]",
    "test -f package.json",
    'for file in *; do echo "$file"; done',
    "check() { vp test; }",
    "{ vp test; }",
    "(( count += 1 ))",
    ". ./script.sh",
    "export NODE_ENV=test",
    "repeat 3 echo ok",
    "return 1",
    "true",
  ])("falls back for shell syntax and internal control commands: %s", (command) => {
    expect(commandProgramName(command)).toBeNull();
  });

  it.each([
    ['rg -n "if|for|while" src', "rg"],
    ["vp test && git status", "vp"],
    ["! git diff --quiet", "git"],
    ["bash -c '! grep -q x f && npm test'", "grep"],
    ["echo `git status`", "echo"],
    ["cat <(rg needle src)", "cat"],
    ['>"" git status', "git"],
    ["nohup 2>'' git status", "git"],
    ['command sudo >"" git status', "git"],
    ["command nohup > out git status", "git"],
    ['command <<<"" -p git status', "git"],
    ['builtin <<<"" -- echo hi', "echo"],
    ["command '>out' git status", null],
    ["exec -a >log label git status", "git"],
  ])(
    "[control:sync-command-50282] uses the first executable-looking program: %s",
    (command, program) => {
      expect(commandProgramName(command)).toBe(program);
    },
  );

  it.each([
    ["cd packages/client-runtime && vp test run", "vp"],
    ["PATH+=:/tools npm test", "npm"],
    ["cd $(find . -type d | head -1) && git status", "git"],
    ["cd /tmp && # use the selected workspace\nnpm test", "npm"],
    ["cd ${ROOT:-path;with;semicolons} && bun test", "bun"],
    ["cd /tmp || exit 1; vp test run", "vp"],
    ["cd /tmp || exit 1\nnpm test", "npm"],
    ["cd /tmp || return 1; make", "make"],
    ["cd /tmp || exit 1 && make", "make"],
    ["builtin cd /tmp || exit 1; make", "make"],
    ["bash -c 'cd /tmp || exit 1; vp test run'", "vp"],
  ])("skips leading cd commands and uses the next useful program: %s", (command, program) => {
    expect(commandProgramName(command)).toBe(program);
  });

  it.each([
    ["source ~/.nvm/nvm.sh && nvm use", "nvm"],
    ["unset DEBUG; node app.js", "node"],
    ["/bin/zsh -lc 'source ~/.nvm/nvm.sh && nvm use'", "nvm"],
    ["sudo [ -f /etc/hosts ] && git status", "git"],
    ["sudo -n [ -d /opt ] && pytest", "pytest"],
    ["sudo [[ -f /etc/hosts ]] && git status", "git"],
    ["true && git --version", "git"],
    ["[ -d /tmp ] || exit 1; make", "make"],
    ["work=$(mktemp -d) || exit 1; make", "make"],
    ["command -v pnpm >/dev/null && pnpm install", "pnpm"],
    ["command -pv node && npm test", "npm"],
    ["command -V rg >/dev/null 2>&1 || exit 1; rg TODO", "rg"],
  ])("skips shell setup commands and uses the next useful program: %s", (command, program) => {
    expect(commandProgramName(command)).toBe(program);
  });

  it.each([
    ["timeout 10s python3 script.py", "python3"],
    ["nice make -j8", "make"],
    ['nice -n -5 python3 -c "print(1)"', "python3"],
    ["nice --adjustment=10 cargo test", "cargo"],
    ["nice -10 cargo test", "cargo"],
    ["nice -n 10 -- git status", "git"],
    ["nice -n 10", "nice"],
    ["nice -n invalid cargo", "nice"],
    ["time -p -- git status", "git"],
    ["time -- npm test", "npm"],
    ["arch -arch arm64 /opt/tools/check", "check"],
    ["timeout 60 script -q /dev/null env CI=1 node app.js", "node"],
    ['script -qec "cd /app && pytest -q" /dev/null', "pytest"],
    ["script -q -a /dev/null git status", "git"],
    ["script log --command='npm test'", "npm"],
    ["script -q log", "script"],
    ['script --quiet --return -c "git status" /dev/null', "git"],
    ['script -qc"npm test" /dev/null', "npm"],
    ["timeout -s KILL 30 npm test", "npm"],
    ["timeout --signal=TERM -v 60 cargo test", "cargo"],
    ["gtimeout -fk5 -- 30 node app.js", "node"],
    ['env -S"FOO=1 git status"', "git"],
    ['env -vS "FOO=1 git status"', "git"],
    ['env -S"FOO=1" git status', "git"],
    ["env - git status", "git"],
    ["sudo --preserve-env=PATH vp test run", "vp"],
    ["sudo --preserve-env vp test run", "vp"],
    ["sudo --prompt='' --command-timeout=30 vp test run", "vp"],
    ["sudo -Sp '' vp test run", "vp"],
    ["sudo --non-interactive --stdin --login vp test run", "vp"],
  ])("unwraps process-launch wrappers: %s", (command, program) => {
    expect(commandProgramName(command)).toBe(program);
  });

  it.each([
    "command -v git",
    "! true || npm test",
    "! cd /tmp && git status",
    "'!' git status",
    "command -v rg || exit 1",
    "pwsh -NoProfile -Command -",
    "powershell -c -",
    "powershell.exe -File -",
    "exec > output.log",
    "env CI=1 cd /tmp && npm test",
    "$PY scripts/check.py",
    "& { Get-Process }",
    "coproc npm test",
    "true || git --version",
    "builtin true || git --version",
    ": || git --version",
    "builtin : || git --version",
    "command : || git --version",
    "cd /tmp || exit 1",
    "cd /tmp && exit 1; make",
    "cd /tmp || exit 1 || make",
    "cd /tmp || exit 1 | make",
    "false || exit 1; make",
    "sudo --preserve-env=PATH",
  ])("does not treat shell lookup and commandless wrapper forms as executions: %s", (command) => {
    expect(commandProgramName(command)).toBeNull();
  });

  it.each([
    [".venv\\Scripts\\python.exe -m pytest", "python.exe"],
    ["cd repo && node_modules\\.bin\\vitest run", "vitest"],
    ["bash -c 'my\\tool --version'", "mytool"],
  ])("uses Windows paths on a Windows host unless a shell overrides it: %s", (input, program) => {
    expect(commandProgramName(input, true)).toBe(program);
  });

  it("uses the command after leading shell comments", () => {
    expect(commandProgramName("# first comment\n  # second comment\ngit status")).toBe("git");
  });

  it.each([
    ["cd /tmp <<-EOF\n\tnot-a-command\n\tEOF\nbun test", "bun"],
    ["cd /tmp <<A <<B\none\nA\ntwo\nB\ngit status", "git"],
    ["cd /tmp <<EOF && pnpm test\nnot-a-command\nEOF\nbun test", "pnpm"],
    ["cd . <<''\npretend\n\nprintf ok", "printf"],
    ["cd repo <<$'E\\x4fF'\nbody\nEOF\ngit status", "git"],
    ["cd repo <<$$'x'\nbody\n$$x\ngit status", "git"],
    ["cd repo <<E$'O\\106'\nbody\nEOF\nmake", "make"],
    ['cd . <<""\npretend\n\nprintf ok', "printf"],
    [": <<< hi\nprintf '%s' visible", "printf"],
    [": <<<-hi && printf '%s' visible", "printf"],
  ])("skips heredoc bodies before finding the next command: %s", (command, program) => {
    expect(commandProgramName(command)).toBe(program);
  });
});

describe("commandDisplayText with shell option terminators", () => {
  it.each([
    ['bash -lc -- "printf ok"', "printf ok"],
    ["zsh --emulate sh -c 'printf ok'", "printf ok"],
    ['bash -eo pipefail -c "printf ok"', "printf ok"],
    ['fish -c -- "printf ok"', 'fish -c -- "printf ok"'],
    ["fish -C 'set -x CI 1' -c 'git status'", "git status"],
    ['bash -c -- "printf ok" arg0', 'bash -c -- "printf ok" arg0'],
    ["ksh -onoclobber run.sh", "ksh -onoclobber run.sh"],
  ])("shows %j as %j", (input, expected) => {
    expect(commandDisplayText(input)).toBe(expected);
  });
});

describe("fish command arguments", () => {
  it.each<[string, string | null, string?]>([
    ["fish -c'git status'", "git", "git status"],
    ["fish -dcomplete -lc'git status'", "git", "git status"],
    ["fish --command='git status'", "git", "git status"],
    ['fish -c"echo a\ngit status"', "echo", "echo a\ngit status"],
    ["fish -c'git status' extra", "git"],
    ["fish -c'echo a' -c'echo b'", "echo"],
    ["fish --command=", null],
  ])("labels and displays %j", (input, program, display = input) => {
    expect([commandProgramName(input), commandDisplayText(input)]).toEqual([program, display]);
  });
});

describe("commandDisplayText with redacted Codex commands", () => {
  // Codex replaces secrets in command text before sending it
  // (codex-rs/secrets/src/sanitizer.rs). Usually the quoting survives.
  it("unwraps a redacted command whose quoting is intact", () => {
    expect(
      commandDisplayText(
        `/bin/zsh -lc 'curl -H "Authorization: Bearer [REDACTED_SECRET]" https://example.com'`,
      ),
    ).toBe('curl -H "Authorization: Bearer [REDACTED_SECRET]" https://example.com');
  });
});

describe("commandDisplayText with Windows shell wrappers", () => {
  it.each([
    [
      `"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "Get-Date -Format 'yyyy-MM-dd HH:mm:ss'"`,
      "Get-Date -Format 'yyyy-MM-dd HH:mm:ss'",
    ],
    [
      `"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoLogo -NoProfile -Command 'rg -n -F "new Date()" .'`,
      'rg -n -F "new Date()" .',
    ],
    ['cmd.exe /c "npm test"', "npm test"],
    ['cmd.exe /c"npm test"', "npm test"],
    ['cmd /k"npm test"', 'cmd /k"npm test"'],
    ["pwsh -NoProfile -Command -", "pwsh -NoProfile -Command -"],
    ['Bash.exe -lc "git status"', "git status"],
    ['"C:\\Program Files\\Git\\bin\\Bash.exe" -lc "rg foo"', "rg foo"],
    [
      'powershell.exe -NoProf -NonI -ep Bypass -ExecutionPol Bypass -wd C:\\repo -Comm "git status"',
      "git status",
    ],
    ['pwsh -v ignored -c "git status"', 'pwsh -v ignored -c "git status"'],
    ['powershell -v 5.1 -c "git status"', "git status"],
  ])("shows %j as %j", (input, expected) => {
    expect(commandDisplayText(input)).toBe(expected);
  });
});

describe("commandDisplayText with ANSI-C and locale quoting", () => {
  it.each([
    ["bash -c $'npm test'", "npm test"],
    ["bash -c $'echo \\'hi\\'; ls'", "echo 'hi'; ls"],
    ['bash -lc $"npm test"', "npm test"],
  ])("shows %j as %j", (input, expected) => {
    expect(commandDisplayText(input)).toBe(expected);
  });
});

describe("ANSI-C escapes in command text", () => {
  it.each([
    ["bash -c $'caf\\xc3\\xa9 --version'", "café", "café --version"],
    ["bash -c $'caf\\303\\251 --version'", "café", "café --version"],
    ["bash -c $'echo \\xef\\xbb\\xbfhi'", "echo", "echo \uFEFFhi"],
    ["bash -c $'echo \\xc3-\\251'", "echo", "echo �-�"],
    ["bash -c $'caf\\u00e9 --version'", "café", "café --version"],
    ["bash -c $'echo \\U0001f680!'", "echo", "echo 🚀!"],
    ["bash -c $'echo \\uD800 \\U00110000'", "echo", "echo \\uD800 \\U00110000"],
    ["bash -c $'echo \\u1b[31m'", "echo", "echo ␛[31m"],
  ])("decodes the program and display text for %j", (input, program, display) => {
    expect([commandProgramName(input), commandDisplayText(input)]).toEqual([program, display]);
  });
});

describe("commandDisplayText control characters", () => {
  it.each([
    ["printf '\u001b[31mred\u001b[0m'", "printf '␛[31mred␛[0m'"],
    ["zsh -lc 'printf \"\u001b[1m\"'", 'printf "␛[1m"'],
    ["printf 'a\\tb'\r\necho done", "printf 'a\\tb'\r\necho done"],
  ])("shows %j as %j", (input, expected) => {
    expect(commandDisplayText(input)).toBe(expected);
  });
});

describe("commandHighlightLanguage", () => {
  it.each([
    ["& ./build.ps1 -Release", "powershell"],
    ["&'C:\\tools\\run.ps1'", "powershell"],
    ["&>/dev/null npm test", "shellscript"],
    ["&>>build.log make", "shellscript"],
    ["cd C:\\repo; & ./build.ps1", "powershell"],
    ["cd C:\\repo\n&'C:\\tools\\build.ps1'", "powershell"],
    ["cd repo; &>log make", "shellscript"],
    ["case $x in a) echo a;& b) echo b;; esac", "shellscript"],
    ["case $x in a) echo a;;& b) echo b;; esac", "shellscript"],
  ] as const)("[control:sync-text-50376] detects %s as %s", (command, language) => {
    expect(commandHighlightLanguage(command)).toBe(language);
  });
});
