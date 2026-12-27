/** One subtitle: when it shows and what it says. Times in seconds. */
export interface Cue {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const TIMING = /(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*-->\s*(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})/;
/** Markup some .srt files carry: <i>, <font …>, {\an8}. */
const MARKUP = /<\/?[a-z][^>]*>|\{\\[^}]*\}/gi;

const seconds = (h: string, m: string, s: string, ms: string): number =>
  Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000;

/** Reads the subtitles of an .srt file. Blocks without a readable timing line are skipped. */
export function parseSrt(text: string): Cue[] {
  const blocks = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const cues: Cue[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const timingIndex = lines.findIndex((line) => TIMING.test(line));
    if (timingIndex < 0) continue;
    const match = TIMING.exec(lines[timingIndex])!;
    const start = seconds(match[1], match[2], match[3], match[4]);
    const end = seconds(match[5], match[6], match[7], match[8]);
    const content = lines.slice(timingIndex + 1).join('\n').replace(MARKUP, '').trim();
    if (end > start && content) cues.push({ start, end, text: content });
  }
  return cues.sort((a, b) => a.start - b.start);
}

function stamp(time: number): string {
  const total = Math.max(0, Math.round(time * 1000));
  const pad = (value: number, digits = 2) => String(value).padStart(digits, '0');
  return `${pad(Math.floor(total / 3_600_000))}:${pad(Math.floor(total / 60_000) % 60)}:${pad(Math.floor(total / 1000) % 60)},${pad(total % 1000, 3)}`;
}

/** Writes subtitles as an .srt file, in time order. */
export function formatSrt(cues: readonly Cue[]): string {
  return [...cues]
    .sort((a, b) => a.start - b.start)
    .map((cue, index) => `${index + 1}\n${stamp(cue.start)} --> ${stamp(cue.end)}\n${cue.text.trim()}\n`)
    .join('\n');
}
