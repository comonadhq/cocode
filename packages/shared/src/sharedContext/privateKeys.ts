export interface TextSpan {
  readonly start: number;
  readonly end: number;
}

interface PrintedLine {
  readonly start: number;
  readonly token: TextSpan;
}

const keyMarker = (edge: "BEGIN" | "END") =>
  new RegExp(`-----${edge} (?:[A-Z0-9]+ )?PRIVATE KEY-----`, "g");

const longestPrefix = 256;
const longestItemBreak = 64;
const space = String.raw`(?:\s|\\+[nrt])`;
const lineNumber = String.raw`(?:${space}|[-+|>:\u2192]|\d)`;
const isLineNumber = new RegExp(`^${lineNumber}*$`);
const cutBefore = new RegExp(`["'\\u2026\\]]${lineNumber}*$`);
const cutAfter = new RegExp(`^${space}*(?:["'\\u2026[]|\\\\+["'])`);
const onlySpace = new RegExp(`^${space}*$`);
const keyHeader = `${lineNumber}{0,64}[A-Za-z][A-Za-z-]{0,64}: [^\\r\\n"\\\\]{0,200}`;
const mostKeyHeaders = 8;

const isKeyCharacter = (character: string | undefined) =>
  character !== undefined && /^[A-Za-z0-9+/=]$/.test(character);
const isEscapeLetter = (character: string | undefined) =>
  character === "n" || character === "r" || character === "t";
const isSpace = (character: string | undefined) =>
  character === " " || character === "\t" || character === "\n" || character === "\r";
const isQuote = (character: string | undefined) => character === '"' || character === "'";
const joinsItems = (character: string | undefined) => character === "," || character === "+";

const beforeBackslashes = (text: string, at: number, floor: number) => {
  let start = at;
  while (start > floor && text[start - 1] === "\\") start -= 1;
  return start;
};
const afterBackslashes = (text: string, at: number) => {
  let end = at;
  while (text[end] === "\\") end += 1;
  return end;
};

const escapeStart = (text: string, end: number, floor: number): number | undefined =>
  isEscapeLetter(text[end - 1]) && end - 2 >= floor && text[end - 2] === "\\"
    ? beforeBackslashes(text, end - 1, floor)
    : undefined;
const escapeEnd = (text: string, start: number): number | undefined => {
  const letter = afterBackslashes(text, start);
  return letter > start && isEscapeLetter(text[letter]) ? letter + 1 : undefined;
};

const itemBreakStart = (text: string, end: number, floor: number): number | undefined => {
  if (!isQuote(text[end - 1])) return undefined;
  let start = beforeBackslashes(text, end - 1, floor);
  let joined = false;
  while (start > floor && end - start < longestItemBreak) {
    const previous = text[start - 1];
    if (joined && isQuote(previous)) return beforeBackslashes(text, start - 1, floor);
    joined ||= joinsItems(previous);
    if (isSpace(previous) || joinsItems(previous)) start -= 1;
    else {
      const escape = escapeStart(text, start, floor);
      if (escape === undefined) return undefined;
      start = escape;
    }
  }
  return undefined;
};
const itemBreakEnd = (text: string, start: number): number | undefined => {
  const quote = afterBackslashes(text, start);
  if (!isQuote(text[quote])) return undefined;
  let end = quote + 1;
  let joined = false;
  while (end < text.length && end - start < longestItemBreak) {
    const next = text[end];
    const nextQuote = afterBackslashes(text, end);
    if (joined && isQuote(text[nextQuote])) return nextQuote + 1;
    joined ||= joinsItems(next);
    if (isSpace(next) || joinsItems(next)) end += 1;
    else {
      const escape = escapeEnd(text, end);
      if (escape === undefined) return undefined;
      end = escape;
    }
  }
  return undefined;
};

const spaceStart = (text: string, end: number, floor: number): number => {
  let start = end;
  while (start > floor) {
    const before = isSpace(text[start - 1])
      ? start - 1
      : (escapeStart(text, start, floor) ?? itemBreakStart(text, start, floor));
    if (before === undefined) return start;
    start = before;
  }
  return start;
};
const spaceEnd = (text: string, start: number, ceiling: number): number => {
  let end = start;
  while (end < ceiling) {
    const after = isSpace(text[end]) ? end + 1 : (escapeEnd(text, end) ?? itemBreakEnd(text, end));
    if (after === undefined) return end;
    end = after;
  }
  return Math.min(end, ceiling);
};

const startsLine = (text: string, at: number, floor: number): boolean => {
  const previous = text[at - 1];
  return (
    previous === "\n" ||
    previous === "\r" ||
    (previous !== "t" && escapeStart(text, at, floor) !== undefined) ||
    itemBreakStart(text, at, floor) !== undefined
  );
};

const lineEnd = (text: string, start: number, ceiling: number): number => {
  let end = start;
  while (end < ceiling) {
    const next = text[end];
    if (next === "\n" || next === "\r" || next === "\u2026" || isQuote(next)) return end;
    if (next === "\\") {
      const letter = afterBackslashes(text, end);
      const next = text[letter];
      if (letter >= ceiling || isQuote(next) || isSpace(next) || next === "n" || next === "r") {
        return end;
      }
      end = letter;
    } else end += 1;
  }
  return Math.min(end, ceiling);
};

const lastToken = (text: string, end: number, floor: number): TextSpan => {
  let start = end;
  while (start > floor) {
    const previous = text[start - 1];
    const escapesSlash =
      previous === "\\" && start < end && (text[start] === "/" || text[start] === "\\");
    if (!isKeyCharacter(previous) && !escapesSlash) break;
    start -= 1;
  }
  const followsBackslash = start < end && text[start - 1] === "\\" && isEscapeLetter(text[start]);
  return { start: followsBackslash ? start + 1 : start, end };
};

const isStrong = (token: string) =>
  !/^[A-Za-z]?[a-z]*$/.test(token) &&
  (token.length >= 40 || (token.length >= 16 && /[0-9+/=]/.test(token)));
const isWeak = (token: string) => /[A-Za-z0-9]/.test(token) && !/^[A-Za-z]?[a-z]*$/.test(token);
const read = (text: string, { start, end }: TextSpan) => text.slice(start, end);

const shapeOf = (prefix: string) =>
  prefix
    .replace(/\d+/g, "0")
    .replace(/\s+|\\+t/g, " ")
    .trim();

const lineStart = (text: string, from: number, floor: number): number | undefined => {
  let start = from;
  while (start > floor && !startsLine(text, start, floor)) {
    if (from - start >= longestPrefix) return undefined;
    start -= 1;
  }
  return start;
};

const lineBefore = (text: string, from: number, floor: number): PrintedLine | undefined => {
  const end = spaceStart(text, from, floor);
  if (end <= floor) return undefined;
  const token = lastToken(text, end, floor);
  const wordBefore = spaceStart(text, token.start, floor);
  if (wordBefore < token.start && isStrong(read(text, lastToken(text, wordBefore, floor)))) {
    return { start: token.start, token };
  }
  return { start: lineStart(text, token.start, floor) ?? floor, token };
};
const lineAfter = (text: string, from: number, ceiling: number): PrintedLine | undefined => {
  const start = spaceEnd(text, from, ceiling);
  const end = spaceStart(text, lineEnd(text, start, ceiling), start);
  if (end <= start) return undefined;
  let wordEnd = start;
  while (wordEnd < end && isKeyCharacter(text[wordEnd])) wordEnd += 1;
  const word = { start, end: wordEnd };
  return spaceEnd(text, wordEnd, ceiling) > wordEnd && isStrong(read(text, word))
    ? { start, token: word }
    : { start, token: lastToken(text, end, start) };
};

const afterCutMark = (prefix: string) => prefix.slice(prefix.search(/[^"'\u2026\]]*$/));
const prefixOf = (text: string, { start, token }: PrintedLine) =>
  afterCutMark(text.slice(Math.max(start, token.start - longestPrefix), token.start));

interface Side {
  readonly lineAt: (previous: PrintedLine | undefined) => PrintedLine | undefined;
  readonly markerShape: string;
  readonly isBesideCut: (line: PrintedLine) => boolean;
}

const keyPartsOf = (
  text: string,
  { lineAt, markerShape, isBesideCut }: Side,
): ReadonlyArray<TextSpan> => {
  const isAtCut = (line: PrintedLine) => {
    const prefix = prefixOf(text, line);
    return (
      isBesideCut(line) && (isLineNumber.test(prefix) || markerShape.endsWith(shapeOf(prefix)))
    );
  };
  const strong: PrintedLine[] = [];
  let nearest: PrintedLine | undefined;
  let farthest: PrintedLine | undefined;
  for (let line = lineAt(undefined); line !== undefined; line = lineAt(line)) {
    const token = read(text, line.token);
    if (isLineNumber.test(prefixOf(text, line) + token)) continue;
    if (isStrong(token)) strong.push(line);
    else if (isWeak(token) && strong.length === 0 && nearest === undefined) nearest = line;
    else {
      farthest = isWeak(token) || isAtCut(line) ? line : undefined;
      break;
    }
  }
  const shape = (line: PrintedLine) => shapeOf(prefixOf(text, line));
  const isNumbered = (line: PrintedLine) => isLineNumber.test(prefixOf(text, line));
  const areAlike = (line: PrintedLine, other: PrintedLine | undefined) =>
    other !== undefined &&
    (shape(line) === shape(other) ||
      (isNumbered(line) && isNumbered(other)) ||
      (isAtCut(other) && shape(line).endsWith(shape(other))));
  const cutLine = farthest !== undefined && isAtCut(farthest) ? farthest : undefined;
  const isNearestKeyPart =
    nearest !== undefined &&
    (areAlike(nearest, strong[0] ?? cutLine) || (farthest === undefined && isAtCut(nearest)));
  const isFarthestKeyPart =
    farthest !== undefined &&
    isWeak(read(text, farthest.token)) &&
    (cutLine !== undefined || strong.slice(-1).some((line) => shape(line) === shape(farthest)));
  return [
    ...(nearest !== undefined && isNearestKeyPart ? [nearest] : []),
    ...strong,
    ...(farthest !== undefined && isFarthestKeyPart ? [farthest] : []),
  ].map(({ token }) => token);
};

const isItemQuote = (text: string, at: number) =>
  itemBreakStart(text, at + 1, 0) !== undefined || itemBreakEnd(text, at) !== undefined;

const isCutBefore = (text: string, at: number, floor: number) => {
  const from = Math.max(floor, at - longestPrefix);
  const before = text.slice(from, at);
  const mark = before.search(cutBefore);
  return mark === -1 ? from === 0 && isLineNumber.test(before) : !isItemQuote(text, from + mark);
};
const isCutAfter = (text: string, at: number, ceiling: number) => {
  const to = Math.min(ceiling, at + longestPrefix);
  const after = text.slice(at, to);
  const mark = /["'\u2026[]/.exec(after)?.index;
  return mark !== undefined && cutAfter.test(after)
    ? !isItemQuote(text, at + mark)
    : to === text.length && onlySpace.test(after);
};

const markerPrefix = (text: string, marker: number, floor: number) => {
  const start = lineStart(text, marker, floor);
  if (start === undefined) return undefined;
  const prefix = text.slice(start, marker);
  const token = lastToken(text, spaceStart(text, marker, start), start);
  return isLineNumber.test(prefix) || (/^\s*\S*\s*$/.test(prefix) && !isWeak(read(text, token)))
    ? { start, shape: shapeOf(afterCutMark(prefix)) }
    : undefined;
};

const keyPartsBefore = (text: string, marker: number, floor: number) => {
  const own = markerPrefix(text, marker, floor);
  return keyPartsOf(text, {
    lineAt: (previous) => lineBefore(text, previous?.start ?? own?.start ?? marker, floor),
    markerShape: own?.shape ?? "",
    isBesideCut: (line) =>
      [line.token.start, line.start]
        .flatMap((at) => [at, spaceStart(text, at, floor)])
        .some((at) => isCutBefore(text, at, floor)),
  });
};

const keyPartsAfter = (text: string, marker: TextSpan, floor: number, ceiling: number) => {
  const header = new RegExp(keyHeader, "y");
  let from = marker.end;
  for (let count = 0; count < mostKeyHeaders; count += 1) {
    header.lastIndex = spaceEnd(text, from, ceiling);
    if (header.lastIndex === from || !header.test(text) || header.lastIndex > ceiling) break;
    from = header.lastIndex;
  }
  return keyPartsOf(text, {
    lineAt: (previous) => lineAfter(text, previous?.token.end ?? from, ceiling),
    markerShape: markerPrefix(text, marker.start, floor)?.shape ?? "",
    isBesideCut: (line) => isCutAfter(text, line.token.end, ceiling),
  });
};

export const privateKeySpans = (text: string): ReadonlyArray<TextSpan> => {
  const markersOf = (edge: "BEGIN" | "END") =>
    [...text.matchAll(keyMarker(edge))].map((match) => ({
      edge,
      start: match.index,
      end: match.index + match[0].length,
    }));
  const markers = [...markersOf("BEGIN"), ...markersOf("END")].sort(
    (left, right) => left.start - right.start,
  );
  const lastEnd = markers.findLastIndex(({ edge }) => edge === "END");
  const whole: TextSpan[] = [];
  const cut: Array<ReadonlyArray<TextSpan>> = [];
  let keyStart: number | undefined;
  let floor = 0;
  for (const [index, marker] of markers.entries()) {
    if (marker.edge === "BEGIN" && index < lastEnd) {
      keyStart ??= marker.start;
    } else if (marker.edge === "BEGIN") {
      const ceiling = markers[index + 1]?.start ?? text.length;
      cut.push(keyPartsAfter(text, marker, floor, ceiling));
    } else if (keyStart === undefined) {
      cut.push(keyPartsBefore(text, marker.start, floor));
    } else {
      whole.push({ start: keyStart, end: marker.end });
      keyStart = undefined;
    }
    floor = marker.end;
  }
  return [whole, ...cut].flat();
};
