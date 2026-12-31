import { assemble, lengthOf } from '../core/magic/assemble';
import { BRIEF_PROMPT, BRIEF_SCHEMA, describeAnswers, readBrief, shotShape, type Answers, type Brief } from '../core/magic/brief';
import { shareOut, type Footage, type Heard } from '../core/magic/footage';
import { PLAN_PROMPT, PLAN_SCHEMA, PlanError, planQuestion, readPlan, type Plan } from '../core/magic/plan';
import { addShot } from '../core/project';
import type { Asset, Sequence } from '../core/types';
import { listenTo, lookAt } from '../media/footage';
import { native, type MagicQuestion } from '../platform/native';
import type { AppContext } from '../ui/context';

/** A failure to tell the user about, as written. */
export class MagicError extends Error {}

/** Pictures sent to the provider in one edit. When what is said matters, few are enough to frame it. */
const PICTURES = 60;
const PICTURES_OF_SPEECH = 24;
/** Over the limit by this much is close enough. */
const LENGTH_TOLERANCE = 1.15;

async function ask(connection: string, question: MagicQuestion, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  const stop = () => void native.magic.cancel(id);
  signal.addEventListener('abort', stop, { once: true });
  try {
    const outcome = await native.magic.ask(id, connection, question);
    signal.throwIfAborted();
    if (!outcome.ok) throw new MagicError(outcome.message ?? 'Se ha cancelado la petición.');
    return outcome.value;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/** Turns what the user has said so far into settings. */
export async function understand(connection: string, answers: Answers, signal: AbortSignal): Promise<Brief> {
  return readBrief(await ask(connection, { model: 'fast', system: BRIEF_PROMPT, content: [{ type: 'text', text: describeAnswers(answers) }], schema: BRIEF_SCHEMA }, signal));
}

/** Opens files without adding them to the project yet. Those already in it are used as they are. */
export async function openFiles({ store, media }: AppContext, paths: readonly string[]): Promise<{ assets: Asset[]; problems: string[] }> {
  const assets: Asset[] = [];
  const problems: string[] = [];
  for (const path of new Set(paths)) {
    const known = store.project.assets.find((a) => a.path === path);
    try {
      if (known && !media.isOnline(known.id)) await media.open(path, known);
      assets.push(known ?? await media.open(path));
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  return { assets, problems };
}

/** Closes the files that were opened for an edit that did not happen. */
export function letGo({ store, media }: AppContext, assets: readonly Asset[]): void {
  for (const asset of assets) if (!store.project.assets.some((a) => a.id === asset.id)) media.close(asset.id);
}

/** Listens to files one after another, from the moment they are chosen. */
export function startListening(app: AppContext, assets: readonly Asset[], modelId: string | null, signal: AbortSignal, onDone: (done: number) => void = () => {}): Promise<Heard[]> {
  const work = async () => {
    const heard: Heard[] = [];
    for (const asset of assets) {
      heard.push(await listenTo(asset, app.media, { modelId, signal }));
      onDone(heard.length);
    }
    return heard;
  };
  const listening = work();
  // Whoever waits for it gets the failure; until then it must not count as unhandled.
  listening.catch(() => {});
  return listening;
}

export type MagicStage = { readonly kind: 'listening' | 'looking'; readonly done: number; readonly total: number } | { readonly kind: 'deciding' };

export interface MagicJob {
  readonly connection: string;
  readonly assets: readonly Asset[];
  /** `media.generation` when the files were opened: another project closes them. */
  readonly generation: number;
  readonly heard: Promise<readonly Heard[]>;
  readonly answers: Answers;
  readonly brief: Brief;
  readonly signal: AbortSignal;
  readonly onStage?: (stage: MagicStage) => void;
}

async function look(app: AppContext, job: MagicJob): Promise<Footage[]> {
  const { assets, brief, signal, onStage } = job;
  const heard = await job.heard;
  const visible = assets.filter((a) => a.kind !== 'audio');
  const budget = shareOut(brief.kind === 'speech' ? Math.max(PICTURES_OF_SPEECH, visible.length) : PICTURES, visible.map((a) => a.duration || 1));
  const footage: Footage[] = [];
  for (const [index, asset] of assets.entries()) {
    onStage?.({ kind: 'looking', done: index, total: assets.length });
    footage.push(await lookAt(asset, heard[index], budget[visible.indexOf(asset)] ?? 0, { media: app.media, luts: app.luts, signal }));
  }
  return footage;
}

/** Asks for the edit and, when it points at something that is not there or runs far too long, once more saying so. */
async function decide({ connection, answers, brief, signal }: MagicJob, footage: readonly Footage[]): Promise<Plan> {
  const content = planQuestion(answers, brief, footage);
  const question = (extra: string): MagicQuestion => ({ model: 'best', system: PLAN_PROMPT, content: extra ? [...content, { type: 'text', text: extra }] : content, schema: PLAN_SCHEMA });
  const again = (problem: string) => ask(connection, question(`Your previous edit could not be used: ${problem}. Decide it again.`), signal);
  let plan: Plan;
  try {
    plan = readPlan(await ask(connection, question(''), signal), footage);
  } catch (error) {
    if (!(error instanceof PlanError)) throw error;
    console.warn('Magic Edit: second try,', error.message);
    try {
      return readPlan(await again(error.message), footage);
    } catch (second) {
      if (!(second instanceof PlanError)) throw second;
      throw new MagicError('No he encontrado un montaje con estos archivos. Prueba a explicarlo de otra manera.');
    }
  }
  const seconds = lengthOf(plan, footage);
  if (brief.maxSeconds === null || seconds <= brief.maxSeconds * LENGTH_TOLERANCE) return plan;
  try {
    return readPlan(await again(`it lasts ${Math.round(seconds)} seconds and the limit is ${brief.maxSeconds}`), footage);
  } catch (error) {
    signal.throwIfAborted();
    // An edit that runs long is better than none.
    console.warn('Magic Edit: kept the long one,', error);
    return plan;
  }
}

export interface MagicResult {
  readonly sequences: readonly Sequence[];
  /** What was asked for and this edit does not do. Empty when nothing. */
  readonly missing: string;
}

/** Makes the edit and opens it on the timeline: files and sequences in a single undo step. */
export async function makeEdit(app: AppContext, job: MagicJob): Promise<MagicResult> {
  const { store, media } = app;
  const { assets, generation, brief, signal, onStage } = job;
  if (!assets.some((a) => a.kind !== 'audio')) throw new MagicError('Hace falta al menos un vídeo o una imagen.');
  const footage = await look(app, job);
  onStage?.({ kind: 'deciding' });
  const plan = await decide(job, footage);
  signal.throwIfAborted();
  if (media.generation !== generation) throw new MagicError('Se ha abierto otro proyecto mientras se montaba el vídeo, así que lo he dejado.');
  const shapes = brief.shapes.length > 0 ? brief.shapes : [shotShape(assets)];
  let sequences: readonly Sequence[] = [];
  store.commit((project) => {
    const fresh = assets.filter((a) => !project.assets.some((b) => b.id === a.id));
    const built = assemble(fresh.reduce((p, a) => addShot(p, a, media.cameraOf(a.id)), project), footage, plan, shapes, { subtitles: brief.subtitles });
    sequences = built.sequences;
    return built.project;
  });
  // Each gets its tab, and the first one stays in view.
  for (const { id } of [...sequences, sequences[0]]) store.openSequence(id);
  app.engine.seek(0);
  return { sequences, missing: plan.missing };
}
