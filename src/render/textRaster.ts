import type { TextStyle } from '../core/types';

/** Largest side of a rasterised text, in pixels. */
const MAX_SIDE = 8192;
const SHADOW_BLUR = 0.14;
const SHADOW_DROP = 0.05;

/** The CSS font shorthand of a style, for the canvas and for asking the browser to load it. */
export function fontSpec(style: TextStyle): string {
  return `${style.italic ? 'italic ' : ''}${style.weight} ${style.size}px "${style.font}", system-ui, sans-serif`;
}

type Context = OffscreenCanvasRenderingContext2D;

function prepare(ctx: Context, style: TextStyle): void {
  ctx.font = fontSpec(style);
  ctx.letterSpacing = `${style.tracking}px`;
  ctx.textBaseline = 'middle';
}

/** Breaks the text into lines no wider than `maxWidth` (0 keeps the line breaks it came with). */
function wrapLines(ctx: Context, content: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of content.split('\n')) {
    if (maxWidth <= 0) {
      lines.push(paragraph);
      continue;
    }
    let line = '';
    for (const word of paragraph.split(' ')) {
      const longer = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(longer).width > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = longer;
      }
    }
    lines.push(line);
  }
  return lines;
}

/**
 * Draws a title or a subtitle on a transparent canvas, centred, with room around it for
 * its box, outline and shadow. Sizes are in sequence pixels; `scale` is how many canvas
 * pixels each of them takes. Null when there is nothing to draw.
 */
export function rasterText(content: string, style: TextStyle, frameWidth: number, scale: number): OffscreenCanvas | null {
  if (!content.trim()) return null;
  const probe = new OffscreenCanvas(1, 1).getContext('2d')!;
  prepare(probe, style);
  const lines = wrapLines(probe, content, (style.wrap / 100) * frameWidth);
  const lineHeight = style.size * style.lineHeight;
  const blockWidth = Math.max(1, ...lines.map((line) => probe.measureText(line).width));
  const blockHeight = lines.length * lineHeight;
  const boxed = style.boxOpacity > 0;
  const shadow = style.shadow > 0 ? style.size * (SHADOW_BLUR * 2 + SHADOW_DROP) : 0;
  const margin = Math.ceil(Math.max(boxed ? style.boxPadding : 0, style.strokeWidth + shadow, style.size * 0.2));
  const width = blockWidth + margin * 2;
  const height = blockHeight + margin * 2;
  const fitted = Math.min(scale, MAX_SIDE / width, MAX_SIDE / height);

  const canvas = new OffscreenCanvas(Math.ceil(width * fitted), Math.ceil(height * fitted));
  const ctx = canvas.getContext('2d')!;
  ctx.scale(fitted, fitted);
  prepare(ctx, style);

  if (boxed) {
    const pad = style.boxPadding;
    ctx.globalAlpha = style.boxOpacity / 100;
    ctx.fillStyle = style.boxColor;
    ctx.beginPath();
    ctx.roundRect(margin - pad, margin - pad, blockWidth + pad * 2, blockHeight + pad * 2, style.boxRadius);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  ctx.textAlign = style.align;
  const x = margin + (style.align === 'left' ? 0 : style.align === 'center' ? blockWidth / 2 : blockWidth);
  const drawLines = (draw: (line: string, y: number) => void) =>
    lines.forEach((line, index) => draw(line, margin + lineHeight * (index + 0.5)));

  if (style.shadow > 0) {
    // Shadow sizes ignore the canvas scale, so they are given in canvas pixels.
    ctx.shadowColor = `rgba(0, 0, 0, ${style.shadow / 100})`;
    ctx.shadowBlur = style.size * SHADOW_BLUR * fitted;
    ctx.shadowOffsetY = style.size * SHADOW_DROP * fitted;
  }
  if (style.strokeWidth > 0) {
    ctx.strokeStyle = style.strokeColor;
    ctx.lineWidth = style.strokeWidth * 2;
    ctx.lineJoin = 'round';
    drawLines((line, y) => ctx.strokeText(line, x, y));
    ctx.shadowColor = 'transparent';
  }
  ctx.fillStyle = style.color;
  drawLines((line, y) => ctx.fillText(line, x, y));
  return canvas;
}
