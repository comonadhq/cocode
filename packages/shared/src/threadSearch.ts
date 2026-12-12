const foldCharacters = (text: string) =>
  text.replace(/ς/g, "σ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"');

function foldThreadSearchCase(text: string): string {
  const lowered = foldCharacters(text.toLowerCase());
  if (lowered.length === text.length) return lowered;

  let folded = "";
  for (const character of text) {
    // Lowercasing İ adds a combining dot. Drop that expansion to preserve source offsets.
    const loweredCharacter = foldCharacters(character.toLowerCase()).replace("i\u0307", "i");
    folded += loweredCharacter.length === character.length ? loweredCharacter : character;
  }
  return folded;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface SearchMatches {
  readonly offsets: number[];
  readonly lengths: number[];
}

function scanThreadSearchOccurrences(text: string, query: string, matches?: SearchMatches): number {
  if (text.length === 0 || query.length === 0) return 0;

  const foldedText = foldThreadSearchCase(text);
  const foldedQuery = foldThreadSearchCase(query);
  const words = foldedQuery.split(/\s+/);
  if (words.length > 1) {
    let count = 0;
    const anchor = words[0] === "" ? "(?<!\\s)" : "";
    const pattern = new RegExp(anchor + words.map(escapeRegExp).join("\\s+"), "g");
    for (const match of foldedText.matchAll(pattern)) {
      matches?.offsets.push(match.index);
      matches?.lengths.push(match[0].length);
      count += 1;
    }
    return count;
  }

  let count = 0;
  let cursor = 0;

  while (cursor <= foldedText.length - foldedQuery.length) {
    const offset = foldedText.indexOf(foldedQuery, cursor);
    if (offset === -1) break;
    matches?.offsets.push(offset);
    matches?.lengths.push(foldedQuery.length);
    count += 1;
    cursor = offset + foldedQuery.length;
  }
  return count;
}

export function countThreadSearchOccurrences(text: string, query: string): number {
  return scanThreadSearchOccurrences(text, query);
}

export function findThreadSearchOccurrences(text: string, query: string): SearchMatches {
  const matches: SearchMatches = { offsets: [], lengths: [] };
  scanThreadSearchOccurrences(text, query, matches);
  return matches;
}
