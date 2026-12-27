import { findSequence } from '../core/project';
import { exportSequence, suggestedBitrate } from '../export/exporter';
import { transcribeSequence } from '../media/speech';
import { native } from '../platform/native';
import type { AppContext } from '../ui/context';
import { toast } from '../ui/dom';
import { COMMANDS } from './index';
import { CommandError, describeCommands, runCommand, type CommandHost, type CommandOutcome } from './registry';

/** What the commands need from the running app. */
export function createHost(app: AppContext): CommandHost {
  const { store, media, luts, engine, actions, projectFile } = app;
  return {
    store,
    projectPath: () => projectFile.path,
    projectName: () => projectFile.name,
    time: () => engine.time,
    seek: (time) => engine.seek(time),
    isOnline: (assetId) => media.isOnline(assetId),
    fileSize: (path) => native.fileSize(path),
    readText: (path) => native.readText(path),
    writeText: (path, text) => native.writeText(path, text),
    importMedia: (paths) => actions.importPaths(paths),
    loadLut: (path) => actions.addLutFile(path),
    saveProject: async (path) => {
      if (path) return projectFile.saveAs(path);
      await projectFile.save();
      return projectFile.path !== null;
    },
    openProject: async (path) => {
      await projectFile.open(path);
      return projectFile.path === path;
    },
    exportVideo: async ({ sequenceId, path, megabits, subtitles }) => {
      const sequence = findSequence(store.project, sequenceId);
      if (!sequence) throw new CommandError('That sequence is gone.');
      engine.pause();
      toast(`Un agente está exportando «${sequence.name}»…`);
      const startedAt = performance.now();
      // Nothing stops the user from opening another project meanwhile. That closes the
      // files being read, so the export gives up instead of finishing with black frames.
      const generation = media.generation;
      const replaced = new AbortController();
      try {
        await exportSequence(store.project, sequenceId, media, luts, {
          bitrate: megabits === null ? suggestedBitrate(sequence.width, sequence.height, sequence.fps) : megabits * 1e6,
          path,
          subtitles,
          signal: replaced.signal,
          onProgress: () => {
            if (media.generation !== generation) replaced.abort();
          },
        });
      } catch (error) {
        if (!replaced.signal.aborted) throw error;
        throw new CommandError('Another project was opened in the app during the export, so it was abandoned. Nothing was written.');
      }
      if (media.generation !== generation) throw new CommandError('Another project was opened in the app during the export: check the file before using it.');
      toast('Exportación del agente terminada.');
      return { bytes: await native.fileSize(path), seconds: (performance.now() - startedAt) / 1000 };
    },
    speechModels: () => native.whisper.list(),
    transcribe: async (sequenceId, modelId, language) => {
      const sequence = findSequence(store.project, sequenceId);
      if (!sequence) throw new CommandError('That sequence is gone.');
      toast(`Un agente está transcribiendo «${sequence.name}»…`);
      native.blockSleep(true);
      try {
        const heard = await transcribeSequence(store.project, sequence, media, { modelId, language, signal: new AbortController().signal });
        if (!heard.ok) throw new CommandError(heard.message ?? 'The transcription was cancelled.');
        return heard.value;
      } finally {
        native.blockSleep(false);
      }
    },
  };
}

type AgentRequest = { readonly method: 'list' } | { readonly method: 'call'; readonly name: string; readonly args: unknown };

/**
 * Lets agents drive the app: answers the requests that come in through the MCP door of
 * the main process. One at a time, in the order they arrive, so two agents never edit
 * over each other half way.
 */
export function serveAgents(app: AppContext): CommandHost {
  const host = createHost(app);
  let queue: Promise<unknown> = Promise.resolve();
  const handle = (request: AgentRequest): Promise<CommandOutcome> => {
    if (request?.method === 'list') return Promise.resolve({ ok: true, result: describeCommands(COMMANDS) });
    if (request?.method === 'call' && typeof request.name === 'string') return runCommand(COMMANDS, host, request.name, request.args);
    return Promise.resolve({ ok: false, error: 'Unknown request.' });
  };
  native.agents.onRequest((id, request) => {
    queue = queue.then(() => handle(request as AgentRequest)).then((outcome) => native.agents.respond(id, outcome));
  });
  return host;
}
