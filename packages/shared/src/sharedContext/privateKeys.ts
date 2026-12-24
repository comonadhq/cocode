export interface TextSpan {
  readonly start: number;
  readonly end: number;
}

const keyMarker = (edge: "BEGIN" | "END") =>
  new RegExp(`-----${edge} (?:[A-Z0-9]+ )?PRIVATE KEY-----`, "g");

const longestWrapper = 256;
const longestGap = 3 * longestWrapper;
const longestSeparator = 64;
const shortestFullLine = 40;
const mostKeyHeaders = 8;
const longestWordPiece = 3;
const shortestLonePiece = 16;
const longestPartOfRandomLine = 4.5;
const longestPartOfRandomPiece = 3;
const escapedBreak = String.raw`(?<!\\)\\+(?:[nr]|u000[aAdD])|%0[aAdD]`;
const lineBreak = String.raw`[\r\n]|${escapedBreak}`;
const escapedTab = String.raw`(?<!\\)\\+t`;
const blanks = String.raw`(?:${escapedBreak}|${escapedTab}|\s)*`;
const escapedCharacter = String.raw`u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[A-Za-z0-9]`;
const htmlBreak = String.raw`(?:<|(?<!\\)\\+u003c)br\s*/?(?:>|\\+u003e)`;
const punctuation = String.raw`(?:${htmlBreak}|${escapedBreak}|${escapedTab}|(?<!\\)\\+["']|[^A-Za-z0-9+/=\\<%])*`;
const patterns = {
  lineBreak: new RegExp(lineBreak, "g"),
  breakOrTab: new RegExp(`${lineBreak}|${escapedTab}`, "g"),
  escape: new RegExp(String.raw`(?<!\\)\\+(?:${escapedCharacter})|%[0-9a-fA-F]{2}`, "g"),
  htmlBreak: new RegExp(htmlBreak, "gi"),
  itemBreak: new RegExp(String.raw`(?<!\\)(\\*["'])(?:[\s,+]|${escapedBreak})*\1`, "g"),
  tabOrSign: new RegExp(String.raw`${escapedTab}|[\s+-]`, "g"),
  quote: /(?<!\\)\\*"/g,
  color: /(?:\u001b|(?<!\\)\\+u001b)(?:\[[0-9;]*m?)?/g,
  run: /[A-Za-z0-9+/=]+/g,
  lastRun: new RegExp(
    String.raw`(?:(\\(?:${escapedCharacter})|%[0-9a-fA-F]{2})|(?<![A-Za-z0-9+/=]))[A-Za-z0-9+/=]*$`,
  ),
  escapeInRun: new RegExp(String.raw`^(?:\\(?:${escapedCharacter})|%[0-9a-fA-F]{2})`),
  cutBefore: /\u2026|\.{3}|(?<!\\)\\*"|\]/g,
  cutAfter: /\u2026|\.{3}|(?<!\\)\\*"|\[/g,
  blanksAtStart: new RegExp(`^${blanks}`),
  punctuationAtStart: new RegExp(`^${punctuation}`),
  punctuationAtEnd: new RegExp(`${punctuation}$`),
  keyHeader: new RegExp(
    String.raw`(?:${escapedBreak}|${escapedTab}|[^A-Za-z\\%]){1,64}[A-Za-z][A-Za-z-]{0,64}: [^\r\n"\\]{0,200}`,
    "y",
  ),
};

const isKeyCharacter = (character: string | undefined) =>
  character !== undefined && /^[A-Za-z0-9+/=]$/.test(character);
const escapeLength = (text: string, at: number) =>
  text[at - 1] === "\\" || text[at - 1] === "%"
    ? (patterns.escapeInRun.exec(text.slice(at - 1, at + 5))?.[0].length ?? 1) - 1
    : 0;
/** Names and paths change between small letters, capitals and digits less often than base64 does. */
const looksRandom = (run: string, longestPart: number) =>
  /[a-z]/.test(run) &&
  /[A-Z]/.test(run) &&
  run.length < longestPart * (run.match(/[A-Z]?[a-z]+|[A-Z]+|[0-9]+/g) ?? []).length;
const isFullLine = (run: string) =>
  run.length >= shortestFullLine && looksRandom(run, longestPartOfRandomLine);
const isWord = (run: string) => /^[A-Za-z]?[a-z]*$/.test(run);
const isName = (run: string) =>
  isWord(run) || (/^[A-Za-z]{8,}$/.test(run) && !looksRandom(run, longestPartOfRandomLine));

const runBefore = (text: string, from: number, floor: number): TextSpan | undefined => {
  let start = from;
  while (start > floor) {
    while (start > floor && !isKeyCharacter(text[start - 1])) start -= 1;
    const end = start;
    while (start > floor) {
      const previous = text[start - 1];
      const escapesSlash =
        previous === "\\" && start < end && (text[start] === "/" || text[start] === "\\");
      if (!isKeyCharacter(previous) && !escapesSlash) break;
      start -= 1;
    }
    const runStart = start + escapeLength(text, start);
    if (runStart < end) return { start: runStart, end };
  }
  return undefined;
};

const runAfter = (text: string, from: number, ceiling: number): TextSpan | undefined => {
  let start = from;
  while (start < ceiling) {
    const skipped = isKeyCharacter(text[start]) ? escapeLength(text, start) : 1;
    if (skipped === 0) break;
    start += skipped;
  }
  let end = start;
  while (end < ceiling) {
    let next = end;
    while (text[next] === "\\") next += 1;
    if (!isKeyCharacter(text[next]) || (next > end && text[next] !== "/")) break;
    end = next + 1;
  }
  return start === end ? undefined : { start, end: Math.min(end, ceiling) };
};

const linesOf = (gap: string) => gap.split(patterns.lineBreak);
const runsIn = (gap: string) => gap.replace(patterns.escape, " ").match(patterns.run) ?? [];
const withoutLastRun = (gap: string) => gap.replace(patterns.lastRun, "$1");
const shapeOf = (gap: string) =>
  linesOf(gap)
    .map((line) =>
      line
        .replace(patterns.color, "")
        .replace(patterns.tabOrSign, " ")
        .replace(/\w+/g, (word) => (/\d/.test(word) ? "0" : word))
        .replace(/ /g, ""),
    )
    .join("\n")
    .replace(/\n+/g, "\n");

const backslashesIn = (escaped: string) => /^\\*/.exec(escaped)?.[0].length ?? 0;
/** JSON doubles the backslashes with each string around a text: 0, 1, 2 and 4 before a line break. */
const quotingOfBreak = (lineBreak: string) =>
  lineBreak.startsWith("%")
    ? Number.POSITIVE_INFINITY
    : backslashesIn(lineBreak) & -backslashesIn(lineBreak);
const quotingOf = (gap: string) => {
  const lineBreak = gap.match(patterns.lineBreak)?.at(-1);
  if (lineBreak !== undefined) return quotingOfBreak(lineBreak);
  const quote = gap.match(patterns.quote)?.at(-1);
  return quote === undefined ? Number.POSITIVE_INFINITY : (backslashesIn(quote) + 1) >> 1;
};
const closesString = (quote: string, quoting: number) =>
  quoting > 0 && (backslashesIn(quote) + 1) % (2 * quoting) !== 0;
const quotesOutside = (gap: string, quoting: number) =>
  [...gap.matchAll(patterns.quote)].filter(([quote]) => closesString(quote, quoting));
const endsString = (gap: string, quoting: number) =>
  quotesOutside(gap.replace(patterns.itemBreak, ""), quoting).length > 0;

const isSeparator = (gap: string) =>
  gap.length <= longestSeparator &&
  linesOf(gap).length === 1 &&
  !/[A-Za-z"]/.test(
    gap
      .replace(patterns.htmlBreak, "")
      .replace(patterns.itemBreak, "")
      .replace(patterns.escape, ""),
  );
const breaksIn = (text: string, quoting: number) =>
  [...text.matchAll(patterns.lineBreak)].filter(([found]) => quotingOfBreak(found) === quoting);
const quotingsIn = (text: string) =>
  new Set((text.match(patterns.lineBreak) ?? []).map(quotingOfBreak));
const contentLines = (gap: string) => {
  const last = gap.match(patterns.lineBreak)?.at(-1);
  const outer = last === undefined ? [] : breaksIn(gap, quotingOfBreak(last));
  const lineStart = outer.at(-1);
  const prefix = shapeOf(gap.slice(lineStart && lineStart.index + lineStart[0].length));
  return outer
    .slice(1)
    .map((next, index) => {
      const previous = outer[index];
      return gap.slice(
        previous === undefined ? 0 : previous.index + previous[0].length,
        next.index,
      );
    })
    .filter((line) => {
      const isEmpty = shapeOf(line) === prefix || !/[A-Za-z=]/.test(line);
      return !isEmpty && !/\b(?:Proc-Type|DEK-Info): /.test(line);
    });
};
const joinsFullLines = (gap: string) =>
  isSeparator(gap) || (linesOf(gap).length > 1 && contentLines(gap).length === 0);

interface Surroundings {
  readonly toEndOfLine: string | undefined;
  readonly toCutMark: ReadonlyArray<string>;
}

interface Side {
  readonly from: number;
  readonly runFrom: (edge: number) => TextSpan | undefined;
  readonly outerEdge: (run: TextSpan) => number;
  readonly gapTo: (edge: number, run: TextSpan) => TextSpan;
  readonly surroundings: (run: TextSpan, quoting: number) => Surroundings;
  readonly isPartOf: (gapShape: string, shape: string) => boolean;
  readonly gapsAtMarker: ReadonlyArray<string>;
  readonly shortLineIn: (
    gap: TextSpan,
  ) => { readonly end: number; readonly gap: string } | undefined;
}

const cutKeyBlock = (text: string, side: Side): TextSpan | undefined => {
  const read = ({ start, end }: TextSpan) => text.slice(start, end);

  const lineFrom = (edge: number, isWanted: (run: string, nth: number) => boolean) => {
    let nth = 0;
    for (let run = side.runFrom(edge); run; run = side.runFrom(side.outerEdge(run))) {
      const gap = side.gapTo(edge, run);
      if (gap.end - gap.start > longestGap) return undefined;
      if (isWanted(read(run), nth)) return { run, gap, wrapper: read(gap) };
      nth += 1;
    }
    return undefined;
  };
  const fullLineFrom = (edge: number) => lineFrom(edge, isFullLine);
  const partFrom = (edge: number, gap: string, quoting: number) => {
    const runsInGap = runsIn(gap).length;
    const part = lineFrom(edge, (_run, nth) => nth === runsInGap);
    if (
      part === undefined ||
      shapeOf(part.wrapper) !== shapeOf(gap) ||
      endsString(part.wrapper, quoting) ||
      (linesOf(gap).length === 1 && !isSeparator(gap))
    ) {
      return undefined;
    }
    const { toEndOfLine, toCutMark } = side.surroundings(part.run, quoting);
    const fits = (wrapper: string) => side.isPartOf(shapeOf(gap), shapeOf(wrapper));
    const isBesideCut = toCutMark.some(fits);
    return {
      run: part.run,
      isKeyPart:
        (isBesideCut || (toEndOfLine !== undefined && fits(toEndOfLine))) &&
        !isWord(read(part.run)),
      isBesideCut,
    };
  };

  const partsBesideMarker = () => {
    for (const gap of side.gapsAtMarker) {
      const quoting = quotingOf(gap);
      const near = partFrom(side.from, gap, quoting);
      if (near === undefined || isName(read(near.run))) continue;
      const far = partFrom(side.outerEdge(near.run), withoutLastRun(gap), quoting);
      if (far?.isBesideCut && (far.isKeyPart || read(far.run).length <= longestWordPiece)) {
        return [near.run, far.run];
      }
      const isLonePiece = near.isKeyPart && near.run.end - near.run.start >= shortestLonePiece;
      if (
        near.isBesideCut ||
        (isLonePiece && looksRandom(read(near.run), longestPartOfRandomPiece))
      )
        return [near.run];
    }
    return [];
  };

  const first = fullLineFrom(side.from);
  const short = first && side.shortLineIn(first.gap);
  if (
    first === undefined ||
    endsString(first.wrapper, quotingOf(first.wrapper)) ||
    (short === undefined && !joinsFullLines(first.wrapper))
  ) {
    const parts = partsBesideMarker();
    return parts.length === 0
      ? undefined
      : {
          start: Math.min(...parts.map(({ start }) => start)),
          end: Math.max(...parts.map(({ end }) => end)),
        };
  }
  const quoting = quotingOf(first.wrapper);
  let gap = short?.gap ?? withoutLastRun(first.wrapper);
  let last = first.run;
  for (let next = fullLineFrom(side.outerEdge(last)); next;) {
    if (endsString(next.wrapper, quoting) || !joinsFullLines(next.wrapper)) break;
    last = next.run;
    gap = next.wrapper;
    next = fullLineFrom(side.outerEdge(last));
  }
  const part = partFrom(side.outerEdge(last), gap, quoting);
  if (part?.isKeyPart) last = part.run;
  return {
    start: Math.min(first.run.start, last.start),
    end: Math.max(short?.end ?? first.run.end, last.end),
  };
};

const cutMarksIn = (text: string, mark: RegExp, quoting: number) =>
  [...text.matchAll(mark)].filter(
    ({ 0: found }) => !found.endsWith('"') || closesString(found, quoting),
  );

const textBefore = (text: string, at: number, floor: number, quoting: number): Surroundings => {
  const from = Math.max(floor, at - longestGap);
  const before = text.slice(from, at);
  const mark = cutMarksIn(before, patterns.cutBefore, quoting).at(-1);
  const cutEnd = mark === undefined ? (from === 0 ? 0 : undefined) : mark.index + mark[0].length;
  const lineStart = [...before.matchAll(patterns.lineBreak)].at(-1)?.index;
  const wrapper = before.slice(cutEnd).replace(patterns.blanksAtStart, "");
  return {
    toEndOfLine: lineStart === undefined ? undefined : before.slice(lineStart),
    toCutMark: cutEnd === undefined ? [] : ["", "\\", "\u001b"].map((lost) => lost + wrapper),
  };
};
const textAfter = (text: string, at: number, ceiling: number, quoting: number): Surroundings => {
  const to = Math.min(ceiling, at + longestGap);
  const after = text.slice(at, to);
  const mark = cutMarksIn(after, patterns.cutAfter, quoting)[0];
  const cutStart = mark?.index ?? (to === text.length ? after.length : undefined);
  const [lineBreak] = after.matchAll(patterns.lineBreak);
  return {
    toEndOfLine:
      lineBreak === undefined ? undefined : after.slice(0, lineBreak.index + lineBreak[0].length),
    toCutMark:
      cutStart === undefined
        ? []
        : [trimBlanksAtEnd(after.slice(0, cutStart)).replace(/[\\\u001b]+$/, "")],
  };
};
const trimBlanksAtEnd = (text: string) => {
  let end = text.length;
  for (const { 0: blank, index } of [...text.matchAll(patterns.breakOrTab)].reverse()) {
    if (/\S/.test(text.slice(index + blank.length, end))) break;
    end = index;
  }
  return text.slice(0, end).trimEnd();
};

const shortLineIn = (text: string, gap: TextSpan) => {
  const between = text.slice(gap.start, gap.end);
  let run = runAfter(text, gap.start, gap.end);
  for (let nth = 0; run && nth < Math.floor((runsIn(between).length - 1) / 2); nth += 1) {
    run = runAfter(text, run.end, gap.end);
  }
  const before = text.slice(gap.start, run?.start ?? gap.start);
  if (
    run !== undefined &&
    joinsFullLines(before) &&
    shapeOf(before) === shapeOf(text.slice(run.end, gap.end))
  ) {
    return { end: run.end, gap: before };
  }
  const [short, ...others] = contentLines(between);
  if (short === undefined || others.length > 0 || runsIn(short).every(isWord)) return undefined;
  const lines = linesOf(between);
  return {
    end: gap.start + between.lastIndexOf(short) + short.length,
    gap: withoutLastRun(`${lines[0]}\n${lines.at(-1)}`),
  };
};

const keyBlockBefore = (text: string, marker: TextSpan, floor: number) => {
  const from = marker.start;
  const before = text.slice(Math.max(floor, from - longestWrapper), from);
  const after = text.slice(marker.end, marker.end + longestWrapper);
  const gapsOnLine = [...quotingsIn(before)].reverse().flatMap((quoting) => {
    const ownLine = before.slice(breaksIn(before, quoting).at(-1)?.index);
    const suffix = after.slice(0, breaksIn(after, quoting)[0]?.index);
    return [suffix.slice(0, quotesOutside(suffix, quoting)[0]?.index) + ownLine, ownLine];
  });
  return cutKeyBlock(text, {
    from,
    runFrom: (edge) => runBefore(text, edge, floor),
    outerEdge: ({ start }) => start,
    gapTo: (edge, { end }) => ({ start: end, end: edge }),
    surroundings: ({ start }, quoting) => textBefore(text, start, floor, quoting),
    isPartOf: (gapShape, shape) => gapShape.endsWith(shape),
    gapsAtMarker: [...gapsOnLine, patterns.punctuationAtEnd.exec(before)?.[0] ?? ""],
    shortLineIn: (gap) => shortLineIn(text, gap),
  });
};

const keyBlockAfter = (text: string, marker: TextSpan, floor: number, ceiling: number) => {
  let from = marker.end;
  for (let count = 0; count < mostKeyHeaders; count += 1) {
    patterns.keyHeader.lastIndex = from;
    if (!patterns.keyHeader.test(text) || patterns.keyHeader.lastIndex > ceiling) break;
    from = patterns.keyHeader.lastIndex;
  }
  const after = text.slice(from, Math.min(ceiling, from + longestWrapper));
  const before = text.slice(Math.max(floor, marker.start - longestWrapper), marker.start);
  const gapsOnLine = [...quotingsIn(after)].flatMap((quoting) => {
    const lineBreak = breaksIn(after, quoting)[0];
    const lineStart = breaksIn(before, quoting).at(-1);
    const ownLine = after.slice(0, lineBreak && lineBreak.index + lineBreak[0].length);
    const prefix = before.slice(lineStart && lineStart.index + lineStart[0].length);
    const quote = quotesOutside(prefix, quoting).at(-1);
    return [ownLine + prefix.slice(quote && quote.index + quote[0].length), ownLine];
  });
  return cutKeyBlock(text, {
    from,
    runFrom: (edge) => runAfter(text, edge, ceiling),
    outerEdge: ({ end }) => end,
    gapTo: (edge, { start }) => ({ start: edge, end: start }),
    surroundings: ({ end }, quoting) => textAfter(text, end, ceiling, quoting),
    isPartOf: (gapShape, shape) => gapShape.startsWith(shape),
    gapsAtMarker: [...gapsOnLine, patterns.punctuationAtStart.exec(after)?.[0] ?? ""].map(
      withoutLastRun,
    ),
    shortLineIn: () => undefined,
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
  const spans: TextSpan[] = [];
  let keyStart: number | undefined;
  let floor = 0;
  for (const [index, marker] of markers.entries()) {
    let span: TextSpan | undefined;
    if (marker.edge === "BEGIN" && index < lastEnd) {
      keyStart ??= marker.start;
    } else if (marker.edge === "BEGIN") {
      span = keyBlockAfter(text, marker, floor, markers[index + 1]?.start ?? text.length);
    } else if (keyStart === undefined) {
      span = keyBlockBefore(text, marker, floor);
    } else {
      span = { start: keyStart, end: marker.end };
      keyStart = undefined;
    }
    if (span !== undefined) spans.push(span);
    floor = marker.end;
  }
  return spans;
};
