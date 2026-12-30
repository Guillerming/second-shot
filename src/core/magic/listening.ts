/** Tells when somebody has finished talking, from how loud the microphone is. */
export interface Listener {
  /** Takes the level of a stretch of sound. Resolves the state after it. */
  hear(level: number, seconds: number): 'waiting' | 'talking' | 'done';
}

export interface ListenerOptions {
  /** Silence that ends a turn, seconds. */
  readonly silence: number;
  /** Longest turn, seconds. */
  readonly longest: number;
}

/** Quieter than this is silence in any room. */
const FLOOR_LEVEL = 0.008;
/** How many times louder than the room a voice is. */
const VOICE_RATIO = 2.5;
/** Sound needed before it counts as talking: a knock on the table is shorter. */
const MIN_VOICE = 0.25;
/** How fast the idea of how loud the room is follows it, per second: down at once, up slowly. */
const ROOM_RISE = 0.15;

export function createListener({ silence, longest }: ListenerOptions): Listener {
  let room = Infinity;
  let voiced = 0;
  let quiet = 0;
  let total = 0;
  let talking = false;
  return {
    hear(level, seconds) {
      room = level < room ? level : room + (level - room) * Math.min(1, ROOM_RISE * seconds);
      const loud = level > Math.max(FLOOR_LEVEL, room * VOICE_RATIO);
      quiet = loud ? 0 : quiet + seconds;
      if (loud) voiced += seconds;
      // Scattered noises do not add up to a voice.
      else if (!talking && quiet > 0.5) voiced = 0;
      talking ||= voiced >= MIN_VOICE;
      if (!talking) return 'waiting';
      total += seconds;
      return quiet >= silence || total >= longest ? 'done' : 'talking';
    },
  };
}
