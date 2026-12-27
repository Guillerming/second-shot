import type { Cue } from './srt';

/** A stretch of speech with its text, as a transcription gives it. */
export interface Segment {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface CaptionLimits {
  /** Longest text of one subtitle: two comfortable lines. */
  readonly maxChars: number;
  /** A subtitle never stays on screen longer than this, however slow the speech. */
  readonly maxSeconds: number;
  /** Reading speed used when a segment comes without a usable end. */
  readonly charsPerSecond: number;
}

export const CAPTION_LIMITS: CaptionLimits = { maxChars: 84, maxSeconds: 7, charsPerSecond: 15 };

const SENTENCE_END = /[.!?…]["»”)]?$/;
const CLAUSE_END = /[,;:]$/;

/**
 * Cuts a text into pieces no longer than `maxChars`, at the end of a sentence when one
 * falls in the second half of the piece, else at a comma, else between two words.
 */
export function splitText(text: string, maxChars: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const pieces: string[] = [];
  let current: string[] = [];
  const length = (list: readonly string[]) => list.join(' ').length;
  const close = (count: number) => {
    pieces.push(current.slice(0, count).join(' '));
    current = current.slice(count);
  };
  for (const word of words) {
    if (current.length > 0 && length([...current, word]) > maxChars) {
      // Look back for the best place to cut within what already fits.
      const half = maxChars / 2;
      const cutAt = (pattern: RegExp) => {
        for (let i = current.length; i > 0; i--) {
          if (length(current.slice(0, i)) < half) return 0;
          if (pattern.test(current[i - 1])) return i;
        }
        return 0;
      };
      close(cutAt(SENTENCE_END) || cutAt(CLAUSE_END) || current.length);
    }
    current.push(word);
    if (SENTENCE_END.test(word) && length(current) >= maxChars / 2) close(current.length);
  }
  if (current.length > 0) close(current.length);
  return pieces;
}

/**
 * Turns transcribed speech into subtitles: long segments are cut into readable pieces that
 * share the time of the segment by their length, no subtitle outstays its limit, and none
 * runs into the next one.
 */
export function fitCues(segments: readonly Segment[], limits: CaptionLimits = CAPTION_LIMITS): Cue[] {
  const cues: Cue[] = [];
  const spoken = segments
    .map((segment) => ({ ...segment, text: segment.text.replace(/\s+/g, ' ').trim() }))
    .filter((segment) => segment.text !== '' && Number.isFinite(segment.start))
    .sort((a, b) => a.start - b.start);
  for (const segment of spoken) {
    const guess = segment.text.length / limits.charsPerSecond;
    const end = Number.isFinite(segment.end) && segment.end > segment.start ? segment.end : segment.start + guess;
    const pieces = splitText(segment.text, limits.maxChars);
    const total = pieces.reduce((sum, piece) => sum + piece.length, 0);
    let at = segment.start;
    for (const piece of pieces) {
      const share = ((end - segment.start) * piece.length) / total;
      cues.push({ start: at, end: at + Math.min(share, limits.maxSeconds), text: piece });
      at += share;
    }
  }
  return cues.map((cue, index) => {
    const next = cues[index + 1];
    return next && cue.end > next.start ? { ...cue, end: Math.max(cue.start, next.start) } : cue;
  }).filter((cue) => cue.end > cue.start);
}
