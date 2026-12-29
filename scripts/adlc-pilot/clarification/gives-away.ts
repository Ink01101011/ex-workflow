import type { Case } from "./case.ts";

/** Words of any answer that say nothing about the case. */
const PLAIN = new Set(
  "that this these those they them their there with from into than then have has been will would can could may might must only also each every some once next before after about between under over one two ten not and nor but for the its our are was were who what when which how all any other another".split(
    " ",
  ),
);

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];

/** The start that close forms of a word share: "stopped", "stops" and "stop". */
function stem(word: string): string {
  const cut = word.replace(/(ing|ed|es|s|e)$/, "");
  return cut === word || cut.length < 4 ? word : cut.replace(/([b-df-hj-np-tv-z])\1$/, "$1");
}

/**
 * The titles and steps that give the decisive fact away: they hold a word of the answer that
 * the brief does not have, or a close form of it, or a word start of `tells`.
 */
export function givenAway(one: Case): string[] {
  const brief = wordsOf(one.brief);
  const shared = new Set(one.shared.map(stem));
  const fromAnswer = wordsOf(one.decisive.answer)
    .filter((word) => word.length > 3 && !PLAIN.has(word))
    .map(stem)
    .filter((start) => !shared.has(start) && !brief.some((word) => word.startsWith(start)));
  const starts = [...new Set([...one.tells, ...fromAnswer])];
  const places: [string, string][] = [
    ["the title", one.title],
    ...Object.entries(one.steps).map(([id, text]): [string, string] => [
      `the step "${id}"`,
      `${id} ${text}`,
    ]),
  ];
  return places.flatMap(([where, text]) => {
    const words = wordsOf(text);
    return starts
      .filter((start) => words.some((word) => word.startsWith(start)))
      .map((start) => `${where} gives the decisive fact away: "${start}"`);
  });
}
