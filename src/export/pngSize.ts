// The preview holds both a multisampled WebGL buffer and a composited 2D canvas.
const pixelBudget = 4096 * 4096;

export function pngSize(sourceWidth: number, sourceHeight: number, input: string | null, maxSide: number) {
  const ratio = sourceHeight / sourceWidth;
  const maxWidth = Math.floor(Math.min(maxSide, maxSide / ratio, Math.sqrt(pixelBudget / ratio)));
  const width = input === null ? sourceWidth : Number(input);
  const valid = input === null || (/^\d+$/.test(input) && width > 0 && width <= maxWidth);
  const height = valid ? Math.max(1, Math.round(width * ratio)) : null;
  return { width, height, maxWidth };
}
