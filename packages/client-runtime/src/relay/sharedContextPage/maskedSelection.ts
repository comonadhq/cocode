interface Letters {
  readonly text: string;
  readonly at: ReadonlyArray<number>;
}

const lettersOf = (text: string): Letters => {
  const at = Array.from(text.matchAll(/[\p{L}\p{N}]/gu), (match) => match.index);
  return { text: at.map((index) => text[index]).join(""), at };
};

const notRendered =
  /!\[[^\]\n]{0,500}\]\([^)\n]{0,2000}\)|\]\([^)\n]{0,2000}\)|&#?\w{1,32};|^[ \t]*\d{1,9}[.)][ \t]/gm;
const htmlOrReference =
  /<(?![a-z][a-z0-9+.-]*:|[^\s<>@]{1,254}@)\/?[a-z][^>\n]{0,500}>|\]\[[^\]\n]{0,200}\]/gi;
const blanked = (markup: string) => " ".repeat(markup.length);
const stars = (hidden: string) => "*".repeat(hidden.length);

const occurrences = (text: string, part: string): ReadonlyArray<number> => {
  const found: number[] = [];
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) found.push(at);
  return found;
};

interface CutWords {
  readonly canStartInside: boolean;
  readonly canEndInside: boolean;
}

/** Finds the selection by its letters, because the rendered message drops the Markdown signs. */
const hideWhereFound = (
  text: string,
  masked: string,
  selected: string,
  raw: Letters,
  cut: CutWords,
): string | undefined => {
  const picked = lettersOf(selected);
  const touches = (letter: number) =>
    raw.at[letter] !== undefined && raw.at[letter - 1] === raw.at[letter] - 1;
  const places = (picked.text === "" ? [] : occurrences(raw.text, picked.text)).filter(
    (place) =>
      (cut.canStartInside || !touches(place)) &&
      (cut.canEndInside || !touches(place + picked.at.length)),
  );
  if (places.length === 0) return undefined;
  const isHidden = (at: number) => masked[at] === "*" && text[at] !== "*";
  const hiddenLetters = new Set<number>();
  const hiddenSigns = new Map<number, Set<string>>();
  for (const place of places) {
    const span = [(raw.at[place - 1] ?? -1) + 1, raw.at[place + picked.at.length]] as const;
    if (text.slice(...span) === masked.slice(...span)) continue;
    for (let index = 0; index <= picked.at.length; index += 1) {
      const at = raw.at[place + index] ?? text.length;
      if (index < picked.at.length && isHidden(at)) hiddenLetters.add(index);
      for (let sign = (raw.at[place + index - 1] ?? -1) + 1; sign < at; sign += 1) {
        if (!isHidden(sign)) continue;
        const signs = hiddenSigns.get(index) ?? new Set();
        hiddenSigns.set(index, signs.add(text.charAt(sign)));
      }
    }
  }
  let letter = 0;
  return Array.from({ length: selected.length }, (_, at) => {
    const character = selected.charAt(at);
    if (picked.at[letter] === at) {
      letter += 1;
      return hiddenLetters.has(letter - 1) ? "*" : character;
    }
    return hiddenSigns.get(letter)?.has(character) === true && character.trim() !== ""
      ? "*"
      : character;
  }).join("");
};

const plainText = (word: string) =>
  word.replace(/&#?\w{1,32};/g, "").replace(/[^\p{L}\p{N}]/gu, "");

const isLetterOrDigit = (character: string | undefined) =>
  character !== undefined && /[\p{L}\p{N}]/u.test(character);
const hideWholePart = (word: string, hidden: string): string =>
  occurrences(word, hidden)
    .filter((at) => !isLetterOrDigit(word[at - 1]) && !isLetterOrDigit(word[at + hidden.length]))
    .reduce(
      (shown, at) => shown.slice(0, at) + stars(hidden) + shown.slice(at + hidden.length),
      word,
    );

const hideKnownWords = (text: string, masked: string, selected: string, cut: CutWords): string => {
  const hiddenWords = Array.from(masked.matchAll(/\*+/g), ({ 0: mask, index }) =>
    text.slice(index, index + mask.length).split(/\s+/),
  )
    .flat()
    .filter((hidden) => plainText(hidden) !== "");
  const hiddenPlainWords = hiddenWords.map(plainText);
  const isHidden = (part: string, startsInside: boolean, endsInside: boolean) => {
    const plain = plainText(part);
    const isLong = plain.length >= 8 && /\d/.test(plain);
    return (
      plain !== "" &&
      hiddenPlainWords.some(
        (hidden) =>
          plain === hidden ||
          (isLong || (startsInside && endsInside)
            ? hidden.includes(plain)
            : (startsInside && hidden.endsWith(plain)) || (endsInside && hidden.startsWith(plain))),
      )
    );
  };
  return selected.replace(/\S+/g, (word, offset: number) => {
    const startsInside = cut.canStartInside && offset === 0;
    const endsInside = cut.canEndInside && offset + word.length === selected.length;
    if (isHidden(word, startsInside, endsInside)) {
      return word.replace(/[^"'(].*?(?=[,.;:)"']*$)/, stars);
    }
    return hiddenWords
      .reduce(hideWholePart, word)
      .replace(/[^=:,;"'(){}<>]+/g, (part, at: number) =>
        isHidden(part, startsInside && at === 0, endsInside && at + part.length === word.length)
          ? stars(part)
          : part,
      );
  });
};

/** Hides in a rendered selection what the masked message hides, and nothing else. */
export function hideMaskedParts(text: string, masked: string, selected: string): string {
  const withoutMarkdown = text.replace(notRendered, blanked);
  const sources = [withoutMarkdown, withoutMarkdown.replace(htmlOrReference, blanked)].map(
    lettersOf,
  );
  const hidden = (part: string, cut: CutWords) => {
    for (const raw of sources) {
      const found = hideWhereFound(text, masked, part, raw, cut);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return (
    hidden(selected, { canStartInside: true, canEndInside: true }) ??
    selected
      .split("\n")
      .map((line, index, lines) => {
        const cut = { canStartInside: index === 0, canEndInside: index === lines.length - 1 };
        return hidden(line, cut) ?? hideKnownWords(text, masked, line, cut);
      })
      .join("\n")
  );
}
