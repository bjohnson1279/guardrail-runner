export function normalizeRepoPath(rawPath: string): string {
  return rawPath.replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * Simple deterministic glob matcher supporting `*` (single segment) and `**` (multi-segment).
 */
export function matchesPathPattern(filePath: string, pattern: string): boolean {
  const normalizedPath = normalizeRepoPath(filePath);
  const normalizedPattern = normalizeRepoPath(pattern);

  if (normalizedPattern === "*" || normalizedPattern === "**") {
    return true;
  }
  if (!normalizedPattern.includes("*")) {
    return (
      normalizedPath === normalizedPattern ||
      normalizedPath.startsWith(`${normalizedPattern.replace(/\/$/, "")}/`)
    );
  }

  const escaped = normalizedPattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__DOUBLE_STAR__/g, ".*");

  const regex = new RegExp(`^${escaped}$`);
  return regex.test(normalizedPath);
}
