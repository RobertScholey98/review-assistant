/** How a request is cut into words: code and quotes are read to the letter, and only what carries no meaning is dropped. Pure. */

export const wordsIn = (text: string): string[] => text.toLowerCase().replace(/[’']/g, "").match(/[\p{L}\p{N}_]+/gu) ?? [];

/** Code and quoted text, which is read to the letter. An apostrophe inside a word opens nothing. */
export const LITERAL = /((`+)[\s\S]+?\2|"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|(?<![\p{L}\p{N}])'[^'\n]+'(?![\p{L}\p{N}]))/gu;
/** After one of these a sentence's first word is a name, as in "Foo should be exported", so its capital counts. */
const AFTER_A_NAME: ReadonlySet<string> = new Set("is are was were has have had should must can could may might will would needs need does do".split(" "));

export type Token = { readonly text: string; readonly literal: boolean };

/**
 * A request's words as written. Only the spacing, a sentence's full stop and the capital of its first word are dropped,
 * since every other sign, quote and capital may be the value the user asks for.
 */
export function tokensIn(text: string): Token[] {
  const tokens: Token[] = [];
  let starts = true;
  let at = 0;
  const prose = (part: string): void => {
    const words = part.split(/\s+/).filter((word) => word !== "");
    words.forEach((word, i) => {
      // The full stop of a sentence that ends in a literal stands on its own.
      if (word === "." && i === 0 && tokens.at(-1)?.literal === true && part.startsWith(".")) return void (starts = true);
      const ends = /[^.]\.$/.test(word);
      const bare = ends ? word.slice(0, -1) : word;
      const folds = starts && /^\p{Lu}\p{Ll}*$/u.test(bare) && !AFTER_A_NAME.has(words[i + 1] ?? "");
      tokens.push({ text: folds ? bare.toLowerCase() : bare, literal: false });
      starts = ends;
    });
  };
  for (const found of text.matchAll(LITERAL)) {
    prose(text.slice(at, found.index));
    tokens.push({ text: found[0], literal: true });
    starts = false;
    at = found.index + found[0].length;
  }
  prose(text.slice(at));
  return tokens;
}

const ARTICLES: ReadonlySet<string> = new Set(["the", "a", "an", "please"]);
/** Whether a word only leads up to the next one. */
export const isArticle = (part: Token): boolean => !part.literal && ARTICLES.has(part.text.toLowerCase());
/** The words cut where code would be, so that "x>=1" and "x >= 1" read alike. A sign stays with its number. */
export function allPartsIn(text: string): Token[] {
  return tokensIn(text).flatMap((token) => (token.literal ? [token] : [...token.text.matchAll(/(?<![\p{L}\p{N}_)\]])[-+−]?\.?\d[\w.%]*|[\p{L}\p{N}_$]+(?:[.'’/-][\p{L}\p{N}_$]+)*|[^\p{L}\p{N}_$\s]+/gu)].map(([part]) => ({ text: part, literal: false }))));
}
export const GIVES: ReadonlySet<string> = new Set(["to", "with", "=", "as", "into"]);
/** A final "A" in "set the label to A" is the assigned value. Keep ordinary articles in prose out of comparisons. */
export function withoutArticles(parts: readonly Token[]): Token[] {
  return parts.filter((part, i) => {
    if (!isArticle(part)) return true;
    const previous = parts[i - 1];
    return i === parts.length - 1 && previous !== undefined && !previous.literal && GIVES.has(previous.text.toLowerCase());
  });
}
export const partsIn = (text: string): Token[] => withoutArticles(allPartsIn(text));

/** What a part stands for, without the quotes a literal is in. */
export const meant = (part: Token): string => (part.literal ? part.text.replace(/^(`+|["'“‘])([\s\S]*?)(`+|["'”’])$/, "$2") : part.text);
export const isValue = (part: Token): boolean => part.literal || /\d/.test(part.text) || /^[^\p{L}\p{N}]+$/u.test(part.text);
export const isPunctuation = (part: Token): boolean => !part.literal && /^[,;:.!?]+$/.test(part.text);
export const alike = (a: Token, b: Token): boolean => meant(a).toLowerCase() === meant(b).toLowerCase();
