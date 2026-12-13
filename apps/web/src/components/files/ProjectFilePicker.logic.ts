import type { ProjectEntry } from "@cocode/contracts";
import { normalizeSearchQuery } from "@cocode/shared/searchRanking";

export const PROJECT_FILE_PICKER_RESULT_LIMIT = 200;

export interface ProjectFilePickerMatch {
  readonly name: string;
  readonly nameMatchIndices: ReadonlyArray<number>;
  readonly path: string;
  readonly pathMatchIndices: ReadonlyArray<number>;
}

const COMBINING_ACCENTS = /[\u0300-\u036f]|[\u1ab0-\u1aff]|[\u1dc0-\u1dff]|[\ufe20-\ufe2f]/gu;

function foldCharacter(char: string) {
  return char.normalize("NFD").replace(COMBINING_ACCENTS, "");
}

function composedCharacters(text: string): string[] {
  const chars: string[] = [];
  for (const char of text) {
    const previous = chars.at(-1);
    if (
      previous !== undefined &&
      char >= "\u0300" &&
      (previous + char).normalize("NFC") !== previous.normalize("NFC") + char.normalize("NFC")
    ) {
      chars[chars.length - 1] = previous + char;
    } else {
      chars.push(char);
    }
  }
  return chars;
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Return null for unmatched subsequences; server-matched entries still render without highlights. */
function findMatchIndices(value: string, queryChars: ReadonlyArray<string>): number[] | null {
  if (queryChars.length === 0) return [];

  // Whole-string lowercasing preserves context-sensitive rules like Greek final sigma (Σ → ς);
  // lowercasing lengthens İ (to i̇) and shortens nothing, so only a length change needs mapping back.
  const normalizedValue = value.toLowerCase();
  const sourceSpans: Array<readonly [number, number]> = [];
  if (normalizedValue.length !== value.length) {
    let sourceOffset = 0;
    for (const char of value) {
      const span = [sourceOffset, sourceOffset + char.length] as const;
      for (let n = char.toLowerCase().length; n > 0; n -= 1) sourceSpans.push(span);
      sourceOffset = span[1];
    }
  }

  const indices: number[] = [];
  let queryIndex = 0;
  let offset = 0;
  let highlighting = false;

  for (const char of composedCharacters(normalizedValue)) {
    const folded = foldCharacter(char);
    const start = sourceSpans[offset]?.[0] ?? offset;
    const end = sourceSpans[offset + char.length - 1]?.[1] ?? offset + char.length;
    offset += char.length;

    if (folded.length > 0 && queryIndex === queryChars.length) break;
    if (folded.length === 0 ? highlighting : folded === queryChars[queryIndex]) {
      for (let i = Math.max(start, (indices.at(-1) ?? -1) + 1); i < end; i += 1) indices.push(i);
      if (folded.length > 0) queryIndex += 1;
      highlighting = true;
    } else if (folded.length > 0) {
      highlighting = false;
    }
  }

  return queryIndex === queryChars.length ? indices : null;
}

export function groupMatchRanges(
  indices: ReadonlyArray<number>,
): Array<readonly [start: number, end: number]> {
  const ranges: Array<[number, number]> = [];
  for (const index of indices) {
    const previous = ranges.at(-1);
    if (previous && previous[1] === index) {
      previous[1] = index + 1;
    } else {
      ranges.push([index, index + 1]);
    }
  }
  return ranges;
}

/** Preserve server ranking and query normalization while filtering files and computing highlights. */
export function getProjectFilePickerMatches(
  entries: ReadonlyArray<ProjectEntry>,
  rawQuery: string,
  limit = PROJECT_FILE_PICKER_RESULT_LIMIT,
): ProjectFilePickerMatch[] {
  if (limit <= 0) return [];

  const queryChars = composedCharacters(
    normalizeSearchQuery(rawQuery, {
      trimLeadingPattern: /^[@./]+/,
    }).replaceAll(/\s/g, ""),
  )
    .map(foldCharacter)
    .filter((char) => char.length > 0);
  const matches: ProjectFilePickerMatch[] = [];

  for (const entry of entries) {
    if (entry.kind !== "file") continue;

    const name = fileName(entry.path);
    const nameMatchIndices = findMatchIndices(name, queryChars);
    const pathMatchIndices = findMatchIndices(entry.path, queryChars);
    matches.push({
      name,
      nameMatchIndices: nameMatchIndices ?? [],
      path: entry.path,
      pathMatchIndices: pathMatchIndices ?? [],
    });
    if (matches.length >= limit) break;
  }

  return matches;
}
