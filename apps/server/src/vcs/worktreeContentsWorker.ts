export function removeWorktreeContents(worktreePath: string, adminDir: string) {
  const fs = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  const gitFile = path.join(worktreePath, ".git");
  if (
    !path.isAbsolute(worktreePath) ||
    !path.isAbsolute(adminDir) ||
    path.basename(path.dirname(adminDir)) !== "worktrees" ||
    !fs.lstatSync(worktreePath).isDirectory() ||
    !fs.lstatSync(gitFile).isFile()
  )
    throw new Error("Expected a linked worktree.");
  const registration = fs.readFileSync(gitFile, "utf8").replace(/\r?\n$/, "");
  const backlink = fs.readFileSync(path.join(adminDir, "gitdir"), "utf8").replace(/\r?\n$/, "");
  if (
    !registration.startsWith("gitdir: ") ||
    fs.realpathSync(path.resolve(worktreePath, registration.slice(8))) !==
      fs.realpathSync(adminDir) ||
    fs.realpathSync(path.resolve(adminDir, backlink)) !== fs.realpathSync(gitFile)
  )
    throw new Error("The linked worktree changed during removal.");
  const moveTree = (from: string, to: string, restoring: boolean) => {
    const mode = fs.lstatSync(from).mode;
    const target = fs.lstatSync(to, { throwIfNoEntry: false });
    if (target && !target.isDirectory()) throw new Error(`Cannot restore directory '${to}'.`);
    if (!target) fs.mkdirSync(to);
    const entries = fs.readdirSync(from, { withFileTypes: true });
    const order = restoring ? -1 : 1;
    entries.sort((a, b) => order * (Number(a.name === ".git") - Number(b.name === ".git")));
    for (const entry of entries) {
      const source = path.join(from, entry.name);
      const destination = path.join(to, entry.name);
      if (entry.isDirectory()) {
        moveTree(source, destination, restoring);
      } else {
        if (restoring && fs.lstatSync(destination, { throwIfNoEntry: false })) {
          throw new Error(`Cannot overwrite a new file at '${destination}'.`);
        }
        fs.renameSync(source, destination);
      }
    }
    if (!target) fs.chmodSync(to, mode);
    fs.rmdirSync(from);
  };

  const staged = fs.mkdtempSync(path.join(path.dirname(worktreePath), ".cocode-removing-"));
  try {
    moveTree(worktreePath, staged, false);
  } catch (cause) {
    try {
      moveTree(staged, worktreePath, true);
    } catch (restoreCause) {
      const failure = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`${failure}. Recover remaining files from '${staged}'.`, {
        cause: restoreCause,
      });
    }
    throw cause;
  }
  fs.rmSync(staged, { recursive: true });
}
