import { pathCurves } from '../core/masks';
import type { Mask, MaskShape } from '../core/types';

type Context = OffscreenCanvasRenderingContext2D;
/** Gives the picture of an image mask, already turned into "white shows, black hides". */
export type MaskImages = (assetId: string) => CanvasImageSource | null;

const rad = (degrees: number) => (degrees * Math.PI) / 180;

function drawShape(ctx: Context, shape: MaskShape, width: number, height: number, images: MaskImages): void {
  ctx.fillStyle = '#fff';
  if (shape.type === 'path') {
    const outline = pathCurves(shape.points);
    if (!outline) return;
    ctx.beginPath();
    ctx.moveTo(outline.start[0] * width, outline.start[1] * height);
    for (const { c1, c2, to } of outline.curves) {
      ctx.bezierCurveTo(c1[0] * width, c1[1] * height, c2[0] * width, c2[1] * height, to[0] * width, to[1] * height);
    }
    ctx.closePath();
    ctx.fill();
    return;
  }
  const w = shape.width * width;
  const h = shape.height * height;
  ctx.translate(shape.x * width, shape.y * height);
  ctx.rotate(rad(shape.rotation));
  if (shape.type === 'image') {
    const picture = images(shape.assetId);
    if (picture) ctx.drawImage(picture, -w / 2, -h / 2, w, h);
    return;
  }
  ctx.beginPath();
  if (shape.type === 'rect') ctx.roundRect(-w / 2, -h / 2, w, h, (shape.radius * Math.min(Math.abs(w), Math.abs(h))) / 2);
  else ctx.ellipse(0, 0, Math.abs(w) / 2, Math.abs(h) / 2, 0, 0, Math.PI * 2);
  ctx.fill();
}

const COMBINE: Record<Mask['mode'], GlobalCompositeOperation> = {
  add: 'source-over',
  subtract: 'destination-out',
  intersect: 'destination-in',
};

/**
 * Draws the masks of a clip into one picture whose opacity says how much of the clip
 * shows at each point. They combine in order, like a stack of layer masks: each one adds
 * to, takes from or keeps only what overlaps with the result so far.
 */
export function rasterMasks(masks: readonly Mask[], width: number, height: number, images: MaskImages): OffscreenCanvas {
  const result = new OffscreenCanvas(width, height);
  const ctx = result.getContext('2d')!;
  // A stack that opens by taking away or by intersecting starts from everything.
  if (masks[0] && masks[0].mode !== 'add') {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
  }
  const single = new OffscreenCanvas(width, height);
  const one = single.getContext('2d')!;
  for (const mask of masks) {
    one.save();
    one.clearRect(0, 0, width, height);
    if (mask.feather > 0) one.filter = `blur(${(mask.feather / 100) * height}px)`;
    drawShape(one, mask.shape, width, height, images);
    one.restore();
    if (mask.invert) {
      one.save();
      one.globalCompositeOperation = 'source-out';
      one.fillStyle = '#fff';
      one.fillRect(0, 0, width, height);
      one.restore();
    }
    ctx.globalCompositeOperation = COMBINE[mask.mode];
    ctx.globalAlpha = mask.opacity / 100;
    ctx.drawImage(single, 0, 0);
  }
  return result;
}

/** Turns a picture into a mask: the brighter a pixel, the more it shows. */
export function lumaToAlpha(source: ImageBitmap, maxSide: number): OffscreenCanvas {
  const shrink = Math.min(1, maxSide / Math.max(source.width, source.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(source.width * shrink)), Math.max(1, Math.round(source.height * shrink)));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    const light = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    data[i + 3] = Math.round((light * data[i + 3]) / 255);
    data[i] = data[i + 1] = data[i + 2] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}
