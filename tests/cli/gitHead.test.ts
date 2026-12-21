import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readGitHeadSha } from "../../src/infrastructure/cli/gitHead.js";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "gr-git-"));
  mkdirSync(join(dir, ".git/refs/heads"), { recursive: true });
  return dir;
}

describe("readGitHeadSha", () => {
  it("follows a loose branch ref from a subdirectory", () => {
    const dir = makeRepo();
    writeFileSync(join(dir, ".git/HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(dir, ".git/refs/heads/main"), `${SHA_A}\n`);
    mkdirSync(join(dir, "src"));
    expect(readGitHeadSha(join(dir, "src"))).toBe(SHA_A);
  });

  it("falls back to packed-refs", () => {
    const dir = makeRepo();
    writeFileSync(join(dir, ".git/HEAD"), "ref: refs/heads/feature\n");
    writeFileSync(join(dir, ".git/packed-refs"), `# pack-refs with: peeled\n${SHA_B} refs/heads/feature\n`);
    expect(readGitHeadSha(dir)).toBe(SHA_B);
  });

  it("reads a detached HEAD (as in CI checkouts)", () => {
    const dir = makeRepo();
    writeFileSync(join(dir, ".git/HEAD"), `${SHA_A}\n`);
    expect(readGitHeadSha(dir)).toBe(SHA_A);
  });

  it("returns undefined for an unborn branch or no repository", () => {
    const dir = makeRepo();
    writeFileSync(join(dir, ".git/HEAD"), "ref: refs/heads/main\n");
    expect(readGitHeadSha(dir)).toBeUndefined();
    expect(readGitHeadSha(mkdtempSync(join(tmpdir(), "gr-nogit-")))).toBeUndefined();
  });
});
