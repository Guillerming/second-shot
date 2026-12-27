import { gradeUniforms, type Grade, type LutData } from '../core/color';
import { MAX_RECT_FOV } from '../core/props';
import { BLEND_MODES, type BlendMode, type Lens, type Projection, type PropValues } from '../core/types';
import { ADJUST_SHADER, BLEND_SHADER, LAYER_SHADER, PRESENT_SHADER, VERTEX_SHADER } from './shaders';

/** A picture the compositor drew, kept on the graphics card so it can be drawn on again or used as a source. */
export interface Surface {
  readonly framebuffer: WebGLFramebuffer;
  readonly texture: WebGLTexture;
  readonly width: number;
  readonly height: number;
}

export interface LutTexture {
  readonly texture: WebGLTexture;
  readonly size: number;
}

/** What every layer has, whether it shows a picture or regrades the ones below. */
interface LayerLook {
  readonly grade: Grade;
  readonly filter: (LutTexture & { readonly amount: number }) | null;
  readonly mask: { readonly texture: WebGLTexture; readonly follows: boolean } | null;
  /** 0..1, already including fades. */
  readonly opacity: number;
}

export interface PictureLayer extends LayerLook {
  readonly kind: 'picture';
  readonly projection: Projection;
  readonly lens: Lens;
  readonly params: PropValues;
  readonly textures: readonly (WebGLTexture | null)[];
  /** Size of the source in its own units, and how many output pixels one of them takes at 100 % scale. */
  readonly srcWidth: number;
  readonly srcHeight: number;
  readonly fit: number;
  readonly rotation: number;
  readonly lensFov: number;
  readonly lensSwap: boolean;
  /** The source is a surface of this compositor. */
  readonly flipY: boolean;
  readonly blend: BlendMode;
  readonly camera: { readonly grade: Grade; readonly lut: LutTexture | null } | null;
}

export interface AdjustmentLayer extends LayerLook {
  readonly kind: 'adjustment';
}

export type DrawLayer = PictureLayer | AdjustmentLayer;

const rad = (degrees: number) => (degrees * Math.PI) / 180;
const UNIT = { tex: 0, tex2: 1, mask: 2, cameraLut: 3, filterLut: 4, back: 5 } as const;
const SAMPLER_UNITS: Readonly<Record<string, number>> = {
  uTex: UNIT.tex, uTex2: UNIT.tex2, uMask: UNIT.mask, uCameraLut: UNIT.cameraLut, uFilterLut: UNIT.filterLut, uBack: UNIT.back,
};

interface Program {
  readonly program: WebGLProgram;
  readonly u: Readonly<Record<string, WebGLUniformLocation>>;
}

export class CompositorError extends Error {}

/** Draws layers bottom to top with WebGL2 and puts the result on a canvas. */
export class Compositor {
  readonly gl: WebGL2RenderingContext;
  private readonly layerProgram: Program;
  private readonly adjustProgram: Program;
  private readonly blendProgram: Program;
  private readonly presentProgram: Program;
  /** Whether surfaces can hold 16 bits per channel, which keeps a chain of corrections from banding. */
  private readonly deep: boolean;
  private readonly neutralLut: WebGLTexture;
  private free = new Map<string, Surface[]>();
  private usedSizes = new Set<string>();

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true }) as WebGL2RenderingContext | null;
    if (!gl) throw new CompositorError('Este equipo no ofrece WebGL2, que hace falta para componer el vídeo.');
    this.gl = gl;
    this.deep = gl.getExtension('EXT_color_buffer_float') !== null || gl.getExtension('EXT_color_buffer_half_float') !== null;
    this.layerProgram = this.link(LAYER_SHADER);
    this.adjustProgram = this.link(ADJUST_SHADER);
    this.blendProgram = this.link(BLEND_SHADER);
    this.presentProgram = this.link(PRESENT_SHADER);
    gl.bindVertexArray(gl.createVertexArray());
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    // Something must sit in the table slots even when a layer uses no table.
    this.neutralLut = this.createLut({ size: 2, data: new Float32Array(32) });
  }

  /** A texture for video frames, stills and anything drawn on a 2D canvas. */
  createTexture(): WebGLTexture {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  /** Copies a picture into a texture. `still` also builds the smaller copies that keep a shrunk still from shimmering. */
  upload(texture: WebGLTexture, source: TexImageSource, still = false): void {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    if (!still) return;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  deleteTexture(texture: WebGLTexture): void {
    this.gl.deleteTexture(texture);
  }

  createLut(lut: LutData): WebGLTexture {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, texture);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, side, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // 3D uploads refuse the premultiply flag that every picture upload here relies on.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, lut.size, lut.size, lut.size, 0, gl.RGBA, gl.FLOAT, lut.data);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    return texture;
  }

  /**
   * Draws the layers, bottom first, and returns the picture. `opaque` starts from black;
   * otherwise from nothing, so the result can be laid over something else.
   * Give the surface back with `release` when done with it.
   */
  compose(layers: readonly DrawLayer[], width: number, height: number, opaque: boolean): Surface {
    const { gl } = this;
    let current = this.acquire(width, height);
    this.target(current);
    gl.clearColor(0, 0, 0, opaque ? 1 : 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    for (const layer of layers) {
      if (layer.opacity <= 0) continue;
      if (layer.kind === 'adjustment') {
        current = this.swap(current, (next) => this.drawAdjustment(layer, current, next));
      } else if (layer.textures[0]) {
        if (layer.blend === 'normal') {
          this.target(current);
          gl.enable(gl.BLEND);
          this.drawPicture(layer, width, height);
        } else {
          const alone = this.acquire(width, height);
          this.target(alone);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.disable(gl.BLEND);
          this.drawPicture(layer, width, height);
          current = this.swap(current, (next) => this.drawBlend(layer.blend, current, alone, next));
          this.release(alone);
        }
      }
    }
    return current;
  }

  /** Puts a surface on the canvas and forgets surfaces of sizes that are no longer in use. */
  present(surface: Surface): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.BLEND);
    gl.useProgram(this.presentProgram.program);
    this.bind(UNIT.tex, surface.texture);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    for (const [size, surfaces] of this.free) {
      if (this.usedSizes.has(size)) continue;
      surfaces.forEach((s) => this.destroy(s));
      this.free.delete(size);
    }
    this.usedSizes.clear();
  }

  /** The pixels of a surface as RGBA bytes, bottom row first, colour multiplied by alpha. For measuring small surfaces: it waits for the graphics card. */
  read(surface: Surface): Uint8Array {
    const { gl } = this;
    const { width, height } = surface;
    gl.bindFramebuffer(gl.FRAMEBUFFER, surface.framebuffer);
    const bytes = new Uint8Array(width * height * 4);
    if (!this.deep) {
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      return bytes;
    }
    const floats = new Float32Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.FLOAT, floats);
    for (let i = 0; i < floats.length; i++) bytes[i] = Math.round(Math.min(1, Math.max(0, floats[i])) * 255);
    return bytes;
  }

  release(surface: Surface): void {
    const key = `${surface.width}x${surface.height}`;
    this.free.set(key, [...(this.free.get(key) ?? []), surface]);
  }

  private acquire(width: number, height: number): Surface {
    const key = `${width}x${height}`;
    this.usedSizes.add(key);
    const spare = this.free.get(key)?.pop();
    if (spare) return spare;
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, this.deep ? gl.RGBA16F : gl.RGBA8, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new CompositorError(`No pude preparar una superficie de ${width} × ${height}.`);
    }
    return { framebuffer, texture, width, height };
  }

  private destroy(surface: Surface): void {
    this.gl.deleteFramebuffer(surface.framebuffer);
    this.gl.deleteTexture(surface.texture);
  }

  /** Runs a pass that reads `current` and writes a fresh surface, which takes its place. */
  private swap(current: Surface, draw: (next: Surface) => void): Surface {
    const next = this.acquire(current.width, current.height);
    this.target(next);
    this.gl.disable(this.gl.BLEND);
    draw(next);
    this.release(current);
    return next;
  }

  private target(surface: Surface): void {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, surface.framebuffer);
    this.gl.viewport(0, 0, surface.width, surface.height);
  }

  private bind(unit: number, texture: WebGLTexture | null, kind: 'flat' | 'table' = 'flat'): void {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(kind === 'flat' ? this.gl.TEXTURE_2D : this.gl.TEXTURE_3D, texture);
  }

  /** The uniforms shared by layers that show a picture and layers that regrade. */
  private setLook({ u }: Program, look: LayerLook): void {
    const { gl } = this;
    const [a, b, k] = gradeUniforms(look.grade);
    gl.uniform4fv(u.uGradeA, a);
    gl.uniform4fv(u.uGradeB, b);
    gl.uniform4fv(u.uGradeK, k);
    gl.uniform1f(u.uOpacity, look.opacity);
    gl.uniform1f(u.uFilterAmount, look.filter?.amount ?? 0);
    gl.uniform1f(u.uFilterSize, look.filter?.size ?? 2);
    this.bind(UNIT.filterLut, look.filter?.texture ?? this.neutralLut, 'table');
    gl.uniform1i(u.uMaskMode, look.mask ? (look.mask.follows ? 2 : 1) : 0);
    this.bind(UNIT.mask, look.mask?.texture ?? null);
  }

  private drawPicture(layer: PictureLayer, width: number, height: number): void {
    const { gl } = this;
    const { u } = this.layerProgram;
    const p = layer.params;
    const pair = layer.projection === 'dualfisheye' && layer.textures[1];
    const mode = layer.projection === 'flat' ? 0 : layer.projection === 'equirect' ? 1 : pair ? 2 : 3;
    const fov = layer.lens === 'rect' ? Math.min(p.fov, MAX_RECT_FOV) : p.fov;

    gl.useProgram(this.layerProgram.program);
    this.setLook(this.layerProgram, layer);
    // A mask that follows the clip needs a clip with edges: a reframed sphere fills the frame.
    if (layer.mask?.follows && mode !== 0) gl.uniform1i(u.uMaskMode, 1);
    this.bind(UNIT.tex2, layer.textures[1] ?? layer.textures[0]);
    this.bind(UNIT.tex, layer.textures[0]);
    gl.uniform2f(u.uOut, width, height);
    gl.uniform1i(u.uMode, mode);
    gl.uniform1i(u.uLens, layer.lens === 'rect' ? 0 : 1);
    gl.uniform1i(u.uQuarterTurns, ((Math.round(layer.rotation / 90) % 4) + 4) % 4);
    gl.uniform2f(u.uSrc, layer.srcWidth, layer.srcHeight);
    gl.uniform1f(u.uFit, layer.fit);
    gl.uniform1f(u.uFlipY, layer.flipY ? 1 : 0);
    gl.uniform4f(u.uView, rad(p.yaw), rad(p.pitch), rad(p.roll), rad(fov));
    gl.uniform4f(u.uXform, p.x / 100, p.y / 100, p.scale / 100, rad(p.rotation));
    gl.uniform1f(u.uLensFov, rad(layer.lensFov));
    gl.uniform1f(u.uLensSwap, layer.lensSwap ? 1 : 0);
    gl.uniform1f(u.uCameraOn, layer.camera ? 1 : 0);
    gl.uniform1f(u.uCameraLutSize, layer.camera?.lut?.size ?? 0);
    this.bind(UNIT.cameraLut, layer.camera?.lut?.texture ?? this.neutralLut, 'table');
    if (layer.camera) {
      const [a, b, k] = gradeUniforms(layer.camera.grade);
      gl.uniform4fv(u.uCameraA, a);
      gl.uniform4fv(u.uCameraB, b);
      gl.uniform4fv(u.uCameraK, k);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private drawAdjustment(layer: AdjustmentLayer, back: Surface, _next: Surface): void {
    const { gl } = this;
    gl.useProgram(this.adjustProgram.program);
    this.setLook(this.adjustProgram, layer);
    this.bind(UNIT.back, back.texture);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private drawBlend(mode: BlendMode, back: Surface, layer: Surface, _next: Surface): void {
    const { gl } = this;
    gl.useProgram(this.blendProgram.program);
    gl.uniform1i(this.blendProgram.u.uBlend, BLEND_MODES.indexOf(mode));
    this.bind(UNIT.back, back.texture);
    this.bind(UNIT.tex, layer.texture);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private link(fragment: string): Program {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX_SHADER], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new CompositorError(`Shader: ${gl.getShaderInfoLog(shader)}`);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new CompositorError(`Programa: ${gl.getProgramInfoLog(program)}`);
    gl.useProgram(program);
    const u: Record<string, WebGLUniformLocation> = {};
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
    for (let index = 0; index < count; index++) {
      const { name } = gl.getActiveUniform(program, index)!;
      const location = gl.getUniformLocation(program, name)!;
      u[name] = location;
      // Each kind of picture keeps its own slot, so a flat one and a table never share one.
      if (name in SAMPLER_UNITS) gl.uniform1i(location, SAMPLER_UNITS[name]);
    }
    return { program, u };
  }
}
