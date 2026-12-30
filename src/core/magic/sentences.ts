import type { Segment } from '../captions';
import type { Sentence } from './footage';

const SENTENCE_END = /[.!?…]["»”')\]]*$/;
const CLAUSE_END = /[,;:]["»”')\]]*$/;
/** Somebody who never stops may never close a sentence: from here on a comma will do. */
const LONG_SECONDS = 20;
/** A silence this long separates two sentences whatever the punctuation says. */
const PAUSE_SECONDS = 1.5;

/** Cuts a segment at the ends of its sentences, sharing its time out by length of text. */
function splitSegment({ start, end, text }: Segment): Sentence[] {
  const groups: string[][] = [[]];
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    groups[groups.length - 1].push(word);
    if (SENTENCE_END.test(word)) groups.push([]);
  }
  const pieces = groups.filter((words) => words.length > 0).map((words) => words.join(' '));
  const total = pieces.reduce((sum, piece) => sum + piece.length, 0);
  let at = start;
  return pieces.map((piece) => {
    const from = at;
    at += ((end - start) * piece.length) / total;
    return { start: from, end: at, text: piece };
  });
}

/** Turns what the speech model heard into whole sentences. */
export function sentencesFrom(segments: readonly Segment[]): Sentence[] {
  const sentences: Sentence[] = [];
  let open: Sentence | null = null;
  const pieces = segments.filter((s) => Number.isFinite(s.start) && s.end > s.start).flatMap(splitSegment);
  for (const piece of pieces) {
    if (open && piece.start - open.end >= PAUSE_SECONDS) {
      sentences.push(open);
      open = null;
    }
    open = open ? { start: open.start, end: piece.end, text: `${open.text} ${piece.text}` } : piece;
    const long = open.end - open.start >= LONG_SECONDS;
    if (SENTENCE_END.test(piece.text) || (long && CLAUSE_END.test(piece.text))) {
      sentences.push(open);
      open = null;
    }
  }
  return open ? [...sentences, open] : sentences;
}
