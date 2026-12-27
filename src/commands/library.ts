import { addCamera, createCamera, findAsset, findCamera, removeAsset, removeCamera, removeLut, updateAsset, updateCamera, updateLut } from '../core/project';
import { PROPS } from '../core/props';
import type { Asset, CameraProfile, Project, Projection } from '../core/types';
import { describeAsset } from './describe';
import { CommandError, define, type Command, type CommandHost } from './registry';
import { bool, filePath, list, num, oneOf, orNull, str, type Schema } from './schema';

function assetOf(host: CommandHost, id: string): Asset {
  const asset = findAsset(host.store.project, id);
  if (!asset) throw new CommandError(`There is no asset with id "${id}". Use asset_list to see the library.`);
  return asset;
}

function cameraOf(project: Project, id: string): CameraProfile {
  const camera = findCamera(project, id);
  if (!camera) throw new CommandError(`There is no camera with id "${id}". project_get lists the cameras.`);
  return camera;
}

function checkLut(project: Project, id: string | null | undefined): void {
  if (id && !project.luts.some((l) => l.id === id)) throw new CommandError(`There is no LUT with id "${id}" in the project. Add the .cube file with lut_add first.`);
}

export const assetCommands: readonly Command[] = [
  define({
    entity: 'asset',
    verb: 'list',
    description: 'Lists the library: the video, audio and image files of the project, with whether each file is there to be read (online).',
    run: (host) => host.store.project.assets.map((a) => describeAsset(host, a)),
  }),
  define<{ paths: string[] }>({
    entity: 'asset',
    verb: 'add',
    description: 'Adds files to the library by their path on this machine: video (mp4, mov, mkv, webm, insv), audio and images. 360 files are recognised by their shape. '
      + 'Files that name their camera are assigned to it. A file already in the library is left alone.',
    input: { paths: list(filePath('Absolute path of a file.'), 'The files to add.', 1) },
    required: ['paths'],
    run: async (host, args) => {
      const known = (path: string) => host.store.project.assets.find((a) => a.path === path);
      const already = args.paths.filter(known);
      const added = await host.importMedia(args.paths);
      const failed = args.paths.filter((path) => !known(path));
      return {
        added: added.map((a) => describeAsset(host, known(a.path) ?? a)),
        ...(already.length > 0 ? { alreadyInLibrary: already } : {}),
        ...(failed.length > 0 ? { couldNotOpen: failed } : {}),
      };
    },
  }),
  define<{ assetId: string; name?: string; projection?: Projection; lensFov?: number; lensSwap?: boolean; cameraId?: string | null }>({
    entity: 'asset',
    verb: 'edit',
    description: 'Changes how a file is read: its name in the library, whether it is flat or 360 (projection), the lenses of a dual-fisheye file, or the camera whose colour correction it shares.',
    input: {
      assetId: str('Id of the asset.'),
      name: str('Name shown in the library.', { minLength: 1 }),
      projection: oneOf(['flat', 'equirect', 'dualfisheye'], 'flat: normal footage. equirect: a stitched 360 picture, twice as wide as tall. dualfisheye: the two raw lenses of a 360 camera.'),
      lensFov: num('Dual fisheye: field of view of each lens, degrees.', { min: 150, max: 240 }),
      lensSwap: bool('Dual fisheye: swaps which lens looks forward.'),
      cameraId: orNull(str('Id of the camera it was shot with. null leaves it without one.')),
    },
    required: ['assetId'],
    run: (host, args) => {
      const { assetId, ...patch } = args;
      const asset = assetOf(host, assetId);
      if (patch.cameraId) cameraOf(host.store.project, patch.cameraId);
      if (patch.projection && asset.kind === 'audio') throw new CommandError('An audio file has no picture to project.');
      host.store.commit((p) => updateAsset(p, asset.id, patch));
      return describeAsset(host, assetOf(host, asset.id));
    },
  }),
  define<{ assetId: string }>({
    entity: 'asset',
    verb: 'delete',
    description: 'Removes a file from the library, with every clip that showed it and every mask drawn from it. The file on disk is not touched.',
    input: { assetId: str('Id of the asset.') },
    required: ['assetId'],
    run: (host, args) => {
      const asset = assetOf(host, args.assetId);
      host.store.commit((p) => removeAsset(p, asset.id));
      return { deleted: asset.id };
    },
  }),
];

const grade = (name: 'exposure' | 'contrast' | 'saturation' | 'temperature' | 'tint'): Schema =>
  num(`${PROPS[name].label}${PROPS[name].unit ? ` (${PROPS[name].unit})` : ''}.`, { min: PROPS[name].min, max: PROPS[name].max });

const CAMERA_FIELDS: Record<string, Schema> = {
  name: str('Name of the camera.', { minLength: 1 }),
  exposure: grade('exposure'),
  contrast: grade('contrast'),
  saturation: grade('saturation'),
  temperature: grade('temperature'),
  tint: grade('tint'),
  lut: orNull(str('Id of a LUT of the project applied first, such as the log to Rec. 709 table of the maker. null for none.')),
};

type CameraArgs = Partial<Omit<CameraProfile, 'id'>>;

export const cameraCommands: readonly Command[] = [
  define<CameraArgs & { name: string }>({
    entity: 'camera',
    verb: 'add',
    description: 'Creates a camera profile: a colour correction shared by every file shot with that camera, applied before anything else. Assign files to it with asset_edit.',
    input: CAMERA_FIELDS,
    required: ['name'],
    run: (host, args) => {
      checkLut(host.store.project, args.lut);
      const camera: CameraProfile = { ...createCamera(args.name), ...args };
      host.store.commit((p) => addCamera(p, camera));
      return camera;
    },
  }),
  define<CameraArgs & { cameraId: string }>({
    entity: 'camera',
    verb: 'edit',
    description: 'Changes the name or the colour correction of a camera. Every clip of its files changes with it.',
    input: { cameraId: str('Id of the camera.'), ...CAMERA_FIELDS },
    required: ['cameraId'],
    run: (host, args) => {
      const { cameraId, ...patch } = args;
      const camera = cameraOf(host.store.project, cameraId);
      checkLut(host.store.project, patch.lut);
      host.store.commit((p) => updateCamera(p, camera.id, patch));
      return cameraOf(host.store.project, camera.id);
    },
  }),
  define<{ cameraId: string }>({
    entity: 'camera',
    verb: 'delete',
    description: 'Deletes a camera profile. Its files stay in the library, without a camera.',
    input: { cameraId: str('Id of the camera.') },
    required: ['cameraId'],
    run: (host, args) => {
      const camera = cameraOf(host.store.project, args.cameraId);
      host.store.commit((p) => removeCamera(p, camera.id));
      return { deleted: camera.id };
    },
  }),
];

function lutOf(project: Project, id: string) {
  const lut = project.luts.find((l) => l.id === id);
  if (!lut) throw new CommandError(`There is no LUT with id "${id}". project_get lists the LUTs.`);
  return lut;
}

export const lutCommands: readonly Command[] = [
  define<{ path: string }>({
    entity: 'lut',
    verb: 'add',
    description: 'Adds a colour table (a .cube file) to the project. It can then be the filter of a clip or of an adjustment layer, or the input table of a camera.',
    input: { path: filePath('Absolute path of the .cube file.') },
    required: ['path'],
    run: async (host, args) => {
      const id = await host.loadLut(args.path);
      if (!id) throw new CommandError('That file could not be used as a colour table: it is missing, or it is not a valid .cube file.');
      return lutOf(host.store.project, id);
    },
  }),
  define<{ lutId: string; name: string }>({
    entity: 'lut',
    verb: 'edit',
    description: 'Renames a colour table of the project.',
    input: { lutId: str('Id of the LUT.'), name: str('Name shown in the app.', { minLength: 1 }) },
    required: ['lutId', 'name'],
    run: (host, args) => {
      const lut = lutOf(host.store.project, args.lutId);
      host.store.commit((p) => updateLut(p, lut.id, { name: args.name }));
      return lutOf(host.store.project, lut.id);
    },
  }),
  define<{ lutId: string }>({
    entity: 'lut',
    verb: 'delete',
    description: 'Removes a colour table from the project and from every clip and camera that used it. The file on disk is not touched.',
    input: { lutId: str('Id of the LUT.') },
    required: ['lutId'],
    run: (host, args) => {
      const lut = lutOf(host.store.project, args.lutId);
      host.store.commit((p) => removeLut(p, lut.id));
      return { deleted: lut.id };
    },
  }),
];
