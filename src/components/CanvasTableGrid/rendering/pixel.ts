/**
 * 描画位置を「物理ピクセル」の境界にそろえる。
 * canvas のテキストは、座標が小数（スクロール位置・セル幅/2・行の中央など）だと、
 * 文字がピクセルの途中に置かれてアンチエイリアスがにじみ、ぼやけて見える。
 * ctx.scale(dpr, dpr) 済みの座標系で、dpr 倍して丸めて戻すことで、常に物理ピクセルにぴったり置く。
 */
export function snapToDevicePixel(ctx: CanvasRenderingContext2D, v: number): number {
  const k = ctx.getTransform().a || 1;
  return Math.round(v * k) / k;
}
