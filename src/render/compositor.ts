import { MAX_RECT_FOV } from '../core/props';
import type { Lens, Projection, PropValues } from '../core/types';
import { FRAGMENT_SHADER, VERTEX_SHADER } from './shaders';

export interface DrawLayer {
  readonly projection: Projection;
  readonly lens: Lens;
  readonly params: PropValues;
  /** 0..1, already including fades. */
  readonly opacity: number;
  readonly textures: readonly (WebGLTexture | null)[];
  readonly srcWidth: number;
  readonly srcHeight: number;
  readonly rotation: number;
  readonly lensFov: number;
  readonly lensSwap: boolean;
}

const UNIFORMS = ['uTex', 'uTex2', 'uMode', 'uLens', 'uQuarterTurns', 'uOut', 'uSrc', 'uView', 'uXform', 'uColor', 'uOpacity', 'uLensFov', 'uLensSwap'] as const;
const rad = (degrees: number) => (degrees * Math.PI) / 180;

export class CompositorError extends Error {}

/** Draws layers bottom to top on a WebGL2 canvas. */
export class Compositor {
  readonly gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private uniforms: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true }) as WebGL2RenderingContext | null;
    if (!gl) throw new CompositorError('Este navegador no ofrece WebGL2, que hace falta para componer el vídeo.');
    this.gl = gl;
    this.program = this.link();
    this.uniforms = Object.fromEntries(UNIFORMS.map((u) => [u, gl.getUniformLocation(this.program, u)])) as Compositor['uniforms'];
    gl.useProgram(this.program);
    gl.uniform1i(this.uniforms.uTex, 0);
    gl.uniform1i(this.uniforms.uTex2, 1);
    gl.bindVertexArray(gl.createVertexArray());
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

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

  upload(texture: WebGLTexture, frame: VideoFrame): void {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
  }

  deleteTexture(texture: WebGLTexture): void {
    this.gl.deleteTexture(texture);
  }

  render(layers: readonly DrawLayer[]): void {
    const { gl, uniforms: u } = this;
    const { width, height } = this.canvas;
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(u.uOut, width, height);

    for (const layer of layers) {
      if (!layer.textures[0] || layer.opacity <= 0) continue;
      const p = layer.params;
      const pair = layer.projection === 'dualfisheye' && layer.textures[1];
      const mode = layer.projection === 'flat' ? 0 : layer.projection === 'equirect' ? 1 : pair ? 2 : 3;
      const fov = layer.lens === 'rect' ? Math.min(p.fov, MAX_RECT_FOV) : p.fov;

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, layer.textures[1] ?? layer.textures[0]);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, layer.textures[0]);
      gl.uniform1i(u.uMode, mode);
      gl.uniform1i(u.uLens, layer.lens === 'rect' ? 0 : 1);
      gl.uniform1i(u.uQuarterTurns, ((Math.round(layer.rotation / 90) % 4) + 4) % 4);
      gl.uniform2f(u.uSrc, layer.srcWidth, layer.srcHeight);
      gl.uniform4f(u.uView, rad(p.yaw), rad(p.pitch), rad(p.roll), rad(fov));
      gl.uniform4f(u.uXform, p.x / 100, p.y / 100, p.scale / 100, rad(p.rotation));
      gl.uniform4f(u.uColor, p.exposure, p.contrast / 100, p.saturation / 100, p.temperature / 100);
      gl.uniform1f(u.uOpacity, layer.opacity);
      gl.uniform1f(u.uLensFov, rad(layer.lensFov));
      gl.uniform1f(u.uLensSwap, layer.lensSwap ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }

  private link(): WebGLProgram {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX_SHADER], [gl.FRAGMENT_SHADER, FRAGMENT_SHADER]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new CompositorError(`Shader: ${gl.getShaderInfoLog(shader)}`);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new CompositorError(`Programa: ${gl.getProgramInfoLog(program)}`);
    return program;
  }
}
