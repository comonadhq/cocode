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
const renderedLettersOf = (message: string): Letters =>
  lettersOf(message.replace(notRendered, (markup) => " ".repeat(markup.length)));

const occurrences = (text: string, part: string): ReadonlyArray<number> => {
  const found: number[] = [];
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) found.push(at);
  return found;
};

/** Finds the selection by its letters, because the rendered message drops the Markdown signs. */
const hideWhereFound = (
  text: string,
  masked: string,
  selected: string,
  raw: Letters,
): string | undefined => {
  const picked = lettersOf(selected);
  const places = picked.text === "" ? [] : occurrences(raw.text, picked.text);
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

const hideKnownWords = (text: string, masked: string, selected: string): string => {
  const hiddenWords = Array.from(masked.matchAll(/\*+/g), ({ 0: stars, index }) =>
    text.slice(index, index + stars.length).split(/\s+/),
  )
    .flat()
    .filter((hidden) => hidden !== "");
  return selected.replace(/\S+/g, (word, offset: number) => {
    const known = hiddenWords.find(
      (hidden) => word === hidden || (hidden.length >= 4 && word.includes(hidden)),
    );
    if (known !== undefined) return word.replaceAll(known, "*".repeat(known.length));
    const isAtEdge = offset === 0 || offset + word.length === selected.length;
    const isCutCredential =
      (isAtEdge || (word.length >= 8 && /\d/.test(word))) &&
      hiddenWords.some((hidden) => hidden.includes(word));
    return isCutCredential ? "*".repeat(word.length) : word;
  });
};

/** Hides in a rendered selection what the masked message hides, and nothing else. */
export function hideMaskedParts(text: string, masked: string, selected: string): string {
  const raw = renderedLettersOf(text);
  return (
    hideWhereFound(text, masked, selected, raw) ??
    selected
      .split("\n")
      .map((line) => hideWhereFound(text, masked, line, raw) ?? hideKnownWords(text, masked, line))
      .join("\n")
  );
}
