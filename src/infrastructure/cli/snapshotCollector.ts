import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import type { InlineSuppression, RepoFile, RepoImport, RepoSnapshot } from "../../domain/index.js";
import { collectContractArtifacts, isTestPath } from "./contract/contractCollector.js";
import { scanInlineIgnores } from "./inlineIgnoreScanner.js";
import { scanJsImports } from "./jsImportScanner.js";
import { scanPhpImports } from "./phpImportScanner.js";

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
  const scan =
    language === "php"
      ? scanPhpImports
      : language === "typescript" || language === "javascript"
        ? scanJsImports
        : undefined;
  return scan ? scan(content).map((found) => ({ sourceFile, ...found })) : [];
}

export interface CollectSnapshotOptions {
  repoId?: string;
  commitSha?: string;
  collectedAt?: string;
  includeContent?: boolean;
  /** Collect OpenAPI documents, routes and Zod objects for the drift rules (default: true). */
  collectContract?: boolean;
  /** Compare with this OpenAPI document instead of the ones found in the directory. */
  openApiFile?: string;
  /** Called with a description of anything that had to be left out. */
  onWarning?: (message: string) => void;
}

export function collectSnapshotFromDirectory(
  rootDir: string,
  options: CollectSnapshotOptions = {}
): RepoSnapshot {
  const files: RepoFile[] = [];
  const imports: RepoImport[] = [];
  const suppressions: InlineSuppression[] = [];
  const documents: string[] = [];
  const js = new Map<string, string>();
  const php = new Map<string, string>();
  const collectContract = options.collectContract ?? true;
  const onWarning = options.onWarning ?? (() => undefined);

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
          suppressions.push(...scanInlineIgnores(relPath, language, content, onWarning));
          if (collectContract && !isTestPath(relPath)) {
            (language === "php" ? php : js).set(relPath, content);
          }
        } else if (language === "json" || language === "yaml") {
          files.push({ path: relPath, language });
          documents.push(relPath);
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
    artifacts: collectContract
      ? collectContractArtifacts({
          rootDir,
          documents,
          js,
          php,
          openApiFile: options.openApiFile,
          onWarning
        })
      : [],
    suppressions
  };
}

export function loadSnapshotFromManifest(manifestPath: string): RepoSnapshot {
  const raw = readFileSync(manifestPath, "utf8");
  return JSON.parse(raw) as RepoSnapshot;
}
