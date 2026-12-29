// Is something named in the words of an entry, as "Netflix" is in "UPI-NETFLIX.COM-8841"? By whole words:
// "Rent" isn't in "CURRENT ACCOUNT FEE".

/** Letters, also with the signs that some scripts add to them, or digits: "SALARY0327" is two words. */
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{M}]+|\p{N}+/gu) ?? [];

/** A name with fewer letters and digits than this is in too many others. */
const SHORTEST = 3;

/** Tells of a text whether it has the words of `name`, one after the other. */
export function named(name: string): (text: string | undefined) => boolean {
  const wanted = wordsOf(name);
  if (wanted.join("").length < SHORTEST) return () => false;
  const longest = wanted.reduce((a, b) => (b.length > a.length ? b : a));
  return (text) => {
    // Splitting a text into words takes far longer than this look, and most texts don't get past it.
    if (!text || !text.toLowerCase().includes(longest)) return false;
    const words = wordsOf(text);
    return words.some((_, i) => wanted.every((w, k) => words[i + k] === w));
  };
}
export const hasName = (text: string | undefined, name: string): boolean => named(name)(text);
