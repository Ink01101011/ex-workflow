/** Text of a worker inside a line that a brief gives as its own: it cannot start a line there. */
export const oneLine = (text: string): string => text.replace(/[\s\u0085]+/g, " ");
