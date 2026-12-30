const timestampLine = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})( UTC)?\](?=\s|$)/;

/** Convert old UTC remark prefixes for display; leave the stored evidence intact. */
function beijingRemarkLine(line: string): string {
  const match = line.match(timestampLine);
  if (!match?.[2]) return line;
  const beijing = new Date(Date.parse(match[1].replace(' ', 'T') + 'Z') + 8 * 60 * 60 * 1000)
    .toISOString().slice(0, 19).replace('T', ' ');
  return `[${beijing}]${line.slice(match[0].length)}`;
}

/** Keep each timestamped entry together with its following multiline details. */
export function sortRemarkEntriesNewestFirst(value: string): string {
  const entries: { timestamp: string | null; lines: string[]; index: number }[] = [];
  for (const originalLine of value.split(/\r?\n/)) {
    const line = beijingRemarkLine(originalLine);
    const timestamp = line.match(timestampLine)?.[1] ?? null;
    if (timestamp || entries.length === 0) {
      entries.push({ timestamp, lines: [line], index: entries.length });
    } else {
      entries[entries.length - 1].lines.push(line);
    }
  }
  return entries
    .sort((a, b) => (a.timestamp === null ? 1 : b.timestamp === null ? -1 : b.timestamp.localeCompare(a.timestamp)) || a.index - b.index)
    .map(entry => entry.lines.join('\n'))
    .join('\n');
}
