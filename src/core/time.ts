/** Formats seconds as HH:MM:SS:FF for a given frame rate. */
export function timecode(seconds: number, fps: number): string {
  const rate = Math.max(1, Math.round(fps));
  const totalFrames = Math.max(0, Math.round(seconds * fps));
  const frames = totalFrames % rate;
  const totalSeconds = Math.floor(totalFrames / rate);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(totalSeconds / 3600))}:${pad(Math.floor(totalSeconds / 60) % 60)}:${pad(totalSeconds % 60)}:${pad(frames)}`;
}

/** Rounds a time to the nearest frame boundary. */
export function snapToFrame(seconds: number, fps: number): number {
  return Math.round(seconds * fps) / fps;
}

/** Short human duration, e.g. 1:05. */
export function shortDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Returns the candidate closest to `value` within `tolerance`, or `value` itself. */
export function snapTo(value: number, candidates: readonly number[], tolerance: number): number {
  let best = value;
  let bestDistance = tolerance;
  for (const candidate of candidates) {
    const distance = Math.abs(candidate - value);
    if (distance <= bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

/** A speed as people say it: 2×, 0,5×, 1,25×. */
export function speedLabel(speed: number): string {
  return `${String(Math.round(speed * 100) / 100).replace('.', ',')}×`;
}
