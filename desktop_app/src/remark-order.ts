const timestampLine = /^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) UTC\](?:\s|$)/;

/** Keep each timestamped entry together with its following multiline details. */
export function sortRemarkEntriesNewestFirst(value: string): string {
  const entries: { timestamp: string | null; lines: string[]; index: number }[] = [];
  for (const line of value.split(/\r?\n/)) {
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
