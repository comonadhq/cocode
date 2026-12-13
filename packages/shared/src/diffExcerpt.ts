export interface DiffReviewLine {
  readonly change: "context" | "add" | "delete";
  readonly content: string;
  readonly oldLineNumber: number | null;
  readonly newLineNumber: number | null;
}

export function getDiffChangeMarker(change: DiffReviewLine["change"]): string {
  if (change === "add") return "+";
  if (change === "delete") return "-";
  return " ";
}

export function findDiffExcerpt(
  lines: ReadonlyArray<DiffReviewLine>,
  excerpt: string,
  nearIndex: number,
) {
  const quoted = excerpt.split("\n").filter((line) => !line.startsWith("@@"));
  if (quoted.length === 0 || quoted.length > lines.length) return null;
  const matchesAt = (index: number) =>
    quoted.every((text, offset) => {
      const line = lines[index + offset];
      return line !== undefined && `${getDiffChangeMarker(line.change)}${line.content}` === text;
    });
  const header = /^@@ -(\d+),\d+ \+(\d+),\d+ @@/.exec(excerpt);
  if (header) {
    const deleted = quoted[0]?.startsWith("-");
    const lineNumber = Number(header[deleted ? 1 : 2]);
    const index = lines.findIndex(
      (line) => (deleted ? line.oldLineNumber : line.newLineNumber) === lineNumber,
    );
    if (index >= 0 && matchesAt(index))
      return { startIndex: index, endIndex: index + quoted.length - 1 };
  }
  const last = lines.length - quoted.length;
  const center = Math.max(0, Math.min(nearIndex, last));
  for (let distance = 0; distance <= Math.max(center, last - center); distance += 1) {
    const left = center - distance;
    if (left >= 0 && matchesAt(left))
      return { startIndex: left, endIndex: left + quoted.length - 1 };
    const right = center + distance;
    if (distance > 0 && right <= last && matchesAt(right))
      return { startIndex: right, endIndex: right + quoted.length - 1 };
  }
  return null;
}
