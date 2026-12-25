const OFFSET_AWARE_ISO_REGEX =
  /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const OFFSET_LESS_ISO_REGEX =
  /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?$/;

const EMBEDDED_ISO_DATETIME_REGEX =
  /\b(\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)\b/g;

export function isOffsetAwareIsoTimestamp(value: string): boolean {
  if (!OFFSET_AWARE_ISO_REGEX.test(value)) {
    return false;
  }
  const parsed = Date.parse(value);
  return !Number.isNaN(parsed);
}

export function isOffsetLessIsoTimestamp(value: string): boolean {
  return OFFSET_LESS_ISO_REGEX.test(value);
}

/** Whether `value` is a real calendar date written as `YYYY-MM-DD`. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  // Date.parse may roll 2026-02-30 over to March.
  return !Number.isNaN(parsed) && new Date(parsed).toISOString().startsWith(value);
}

/** Whether the UTC date of `timestamp` is later than `date` (`YYYY-MM-DD`). */
export function isAfterIsoDate(timestamp: string, date: string): boolean {
  return new Date(timestamp).toISOString().slice(0, 10) > date;
}

export function findOffsetLessIsoTimestampsInText(
  content: string
): Array<{ line: number; value: string }> {
  const results: Array<{ line: number; value: string }> = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i] ?? "";
    EMBEDDED_ISO_DATETIME_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = EMBEDDED_ISO_DATETIME_REGEX.exec(lineText)) !== null) {
      const candidate = match[1];
      if (candidate && isOffsetLessIsoTimestamp(candidate)) {
        results.push({ line: i + 1, value: candidate });
      }
    }
  }
  return results;
}
