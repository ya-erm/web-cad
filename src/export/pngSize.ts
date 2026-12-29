// The preview holds both a multisampled WebGL buffer and a composited 2D canvas.
const pixelBudget = 4096 * 4096;

export function pngSize(sourceWidth: number, sourceHeight: number, input: string | null, maxSide: number, axis: 'width' | 'height' = 'width') {
  const vertical = axis === 'height';
  const [source, other] = vertical ? [sourceHeight, sourceWidth] : [sourceWidth, sourceHeight];
  const paired = (value: number) => Math.max(1, Math.round(value * other / source));
  // Check the rounded result too, so the displayed maximum is safe for either axis.
  let maxInput = Math.floor(Math.min(maxSide, maxSide * source / other, Math.sqrt(pixelBudget * source / other)));
  while (maxInput * paired(maxInput) > pixelBudget) maxInput--;
  const value = input === null ? source : Number(input);
  if (input !== null && (!/^\d+$/.test(input) || value < 1 || value > maxInput))
    return { width: null, height: null, maxInput };
  const linked = paired(value);
  return { width: vertical ? linked : value, height: vertical ? value : linked, maxInput };
}
