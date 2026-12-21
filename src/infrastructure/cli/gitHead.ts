import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

const SHA_REGEX = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

function findGitDir(startDir: string): string | undefined {
  let current = resolve(startDir);
  for (;;) {
    const candidate = join(current, ".git");
    if (existsSync(candidate)) {
      if (statSync(candidate).isDirectory()) return candidate;
      // Worktrees and submodules use a `.git` file: "gitdir: <path>"
      const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(candidate, "utf8"));
      if (pointer?.[1]) {
        const target = pointer[1].trim();
        return isAbsolute(target) ? target : resolve(current, target);
      }
      return undefined;
    }
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function readRef(gitDir: string, commonDir: string, ref: string): string | undefined {
  for (const dir of [gitDir, commonDir]) {
    const loose = join(dir, ref);
    if (existsSync(loose)) {
      const value = readFileSync(loose, "utf8").trim();
      if (SHA_REGEX.test(value)) return value;
    }
  }
  const packed = join(commonDir, "packed-refs");
  if (existsSync(packed)) {
    for (const line of readFileSync(packed, "utf8").split(/\r?\n/)) {
      const [sha, name] = line.trim().split(/\s+/);
      if (name === ref && sha && SHA_REGEX.test(sha)) return sha;
    }
  }
  return undefined;
}

/**
 * Reads the commit SHA that HEAD points to without spawning `git`.
 * Returns undefined outside a repository or for an unborn branch.
 */
export function readGitHeadSha(startDir: string): string | undefined {
  try {
    const gitDir = findGitDir(startDir);
    if (!gitDir) return undefined;
    const commonDirFile = join(gitDir, "commondir");
    const commonDir = existsSync(commonDirFile)
      ? resolve(gitDir, readFileSync(commonDirFile, "utf8").trim())
      : gitDir;
    const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    if (SHA_REGEX.test(head)) return head;
    const ref = /^ref:\s*(.+)$/.exec(head)?.[1]?.trim();
    return ref ? readRef(gitDir, commonDir, ref) : undefined;
  } catch {
    return undefined;
  }
}
