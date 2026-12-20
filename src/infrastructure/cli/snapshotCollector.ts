import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import type { RepoFile, RepoImport, RepoSnapshot } from "../../domain/index.js";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  "vendor",
  ".next",
  ".turbo"
]);

const ESM_IMPORT_REGEX = /^\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/;
const CJS_REQUIRE_REGEX = /\brequire\(\s*["']([^"']+)["']\s*\)/g;
const PHP_USE_REGEX = /^\s*use\s+([A-Za-z0-9_\\]+)(?:\s+as\s+[A-Za-z0-9_]+)?\s*;/;

function detectLanguage(filePath: string): RepoFile["language"] {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts") return "typescript";
  if (ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") return "javascript";
  if (ext === ".php") return "php";
  if (ext === ".json") return "json";
  if (ext === ".yaml" || ext === ".yml") return "yaml";
  return "other";
}

export function extractImportsFromSource(
  sourceFile: string,
  language: RepoFile["language"],
  content: string
): RepoImport[] {
  const imports: RepoImport[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i] ?? "";
    const lineNum = i + 1;

    if (language === "typescript" || language === "javascript") {
      const esmMatch = ESM_IMPORT_REGEX.exec(lineText);
      if (esmMatch?.[1]) {
        imports.push({
          sourceFile,
          targetSpecifier: esmMatch[1],
          line: lineNum,
          kind: /^\s*import\s+type\b/.test(lineText) ? "type-only" : "esm"
        });
      }
      CJS_REQUIRE_REGEX.lastIndex = 0;
      let cjsMatch: RegExpExecArray | null;
      while ((cjsMatch = CJS_REQUIRE_REGEX.exec(lineText)) !== null) {
        if (cjsMatch[1]) {
          imports.push({
            sourceFile,
            targetSpecifier: cjsMatch[1],
            line: lineNum,
            kind: "cjs"
          });
        }
      }
    } else if (language === "php") {
      const phpMatch = PHP_USE_REGEX.exec(lineText);
      if (phpMatch?.[1]) {
        imports.push({
          sourceFile,
          targetSpecifier: phpMatch[1],
          line: lineNum,
          kind: "php-use"
        });
      }
    }
  }

  return imports;
}

export interface CollectSnapshotOptions {
  repoId?: string;
  commitSha?: string;
  collectedAt?: string;
  includeContent?: boolean;
}

export function collectSnapshotFromDirectory(
  rootDir: string,
  options: CollectSnapshotOptions = {}
): RepoSnapshot {
  const files: RepoFile[] = [];
  const imports: RepoImport[] = [];

  const walk = (currentDir: string): void => {
    const entries = readdirSync(currentDir).sort();
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry)) continue;
      const fullPath = join(currentDir, entry);
      const stat = statSync(fullPath);
      if (stat.isDirectory()) {
        walk(fullPath);
      } else if (stat.isFile()) {
        const relPath = relative(rootDir, fullPath).replace(/\\/g, "/");
        const language = detectLanguage(relPath);
        if (language === "typescript" || language === "javascript" || language === "php") {
          const content = readFileSync(fullPath, "utf8");
          const linesOfCode = content.split(/\r?\n/).length;
          files.push({
            path: relPath,
            language,
            linesOfCode,
            content: options.includeContent ? content : undefined
          });
          imports.push(...extractImportsFromSource(relPath, language, content));
        } else if (language === "json" || language === "yaml") {
          files.push({ path: relPath, language });
        }
      }
    }
  };

  walk(rootDir);

  return {
    repoId: options.repoId ?? basename(rootDir),
    commitSha: options.commitSha,
    collectedAt: options.collectedAt ?? new Date().toISOString(),
    files,
    imports,
    artifacts: []
  };
}

export function loadSnapshotFromManifest(manifestPath: string): RepoSnapshot {
  const raw = readFileSync(manifestPath, "utf8");
  return JSON.parse(raw) as RepoSnapshot;
}
