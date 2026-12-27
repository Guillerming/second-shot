import type { Cue } from './srt';
import { addTrack, clipEnd, createClip } from './timeline';
import type { Clip, Project, Sequence } from './types';

export const isSubtitle = (clip: Clip): boolean => clip.source.type === 'text' && clip.source.style === null;

/** Puts subtitles on a subtitle track, a new one of their own unless one is given, keeping their times as they are. */
export function addCues(
  sequence: Sequence, cues: readonly Cue[], offset = 0, onTrackId?: string,
): { sequence: Sequence; trackId: string; clips: Clip[] } {
  const withTrack = onTrackId ? sequence : addTrack(sequence, 'subtitle');
  const trackId = onTrackId ?? withTrack.tracks[0].id;
  const clips = cues.map((cue) => createClip({ type: 'text', content: cue.text, style: null }, trackId, cue.start + offset, cue.end - cue.start));
  return { sequence: { ...withTrack, clips: [...withTrack.clips, ...clips] }, trackId, clips };
}

/** The subtitles of a sequence in time order: of one track, or of every subtitle track that is not hidden. */
export function cuesOf(sequence: Sequence, trackId?: string): Cue[] {
  const tracks = sequence.tracks.filter((t) => t.kind === 'subtitle' && (trackId ? t.id === trackId : !t.muted));
  return sequence.clips
    .filter((clip) => isSubtitle(clip) && tracks.some((t) => t.id === clip.trackId))
    .map((clip) => ({ start: clip.start, end: clipEnd(clip), text: clip.source.type === 'text' ? clip.source.content : '' }))
    .sort((a, b) => a.start - b.start);
}

/** Whether a sequence shows subtitles, its own or those of a sequence nested in it at any depth. */
export function showsSubtitles(project: Project, sequence: Sequence, seen: readonly string[] = []): boolean {
  if (seen.includes(sequence.id)) return false;
  if (cuesOf(sequence).length > 0) return true;
  return sequence.clips.some((clip) => {
    const inner = clip.source.type === 'sequence' ? project.sequences.find((s) => s.id === (clip.source as { sequenceId: string }).sequenceId) : undefined;
    return inner !== undefined && showsSubtitles(project, inner, [...seen, sequence.id]);
  });
}
