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
  for (const name of fs.readdirSync(worktreePath)) {
    if (name !== ".git") fs.rmSync(path.join(worktreePath, name), { recursive: true });
  }
}
