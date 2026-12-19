/**
 * 【部品: rendering / ヘッダ】
 * 列ヘッダ・行ヘッダ・左上コーナー。
 * 分割している場合は、左右・上下の pane ごとに別々のスクロール量でクリップして描く
 * （ある pane のヘッダが、隣の pane の上にはみ出して見えないようにする）。
 * 分割バーがある（分割モード）ときは、左・上の pane の最後の列（行）の右辺（下辺）を、pane の内側の端に引く
 * （この辺は隣の pane の先頭の境界線が担っていたが、バーの分だけ離れてクリップの外になるため。drawCells と同じ）。
 */
import { filterButtonRect, FILTER_BUTTON_RIGHT_GAP, FILTER_BUTTON_W, type FilterButtonRect } from "../lib/filterButton";
import { colEdgeX, rowEdgeY } from "../lib/geometry";
import { snapToDevicePixel } from "./pixel";
import type { DrawFrame } from "./types";

export function drawHeaders(f: DrawFrame): void {
    const { ctx, source, metrics, theme, scroll, sel, width, height } = f;
    const { headerWidth, headerHeight } = source;

    const selX = colEdgeX(source, metrics, scroll, sel.range.c1);
    const selWidth = colEdgeX(source, metrics, scroll, sel.range.c2) + source.colWidths[sel.range.c2] - selX;
    const selY = rowEdgeY(source, metrics, scroll, sel.range.r1);
    const selHeight = rowEdgeY(source, metrics, scroll, sel.range.r2) + source.rowHeights[sel.range.r2] - selY;

    // --- 列ヘッダ ---
    ctx.fillStyle = theme.headerBackground;
    ctx.fillRect(headerWidth, 0, width - headerWidth, headerHeight);
    for (const seg of f.view.cols) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(seg.clipStart, 0, seg.clipSize, headerHeight + 1);
        ctx.clip();
        ctx.textAlign = "center";
        for (let c = seg.first; c < seg.end && metrics.colOffsets[c] < seg.lastOffset; c++) {
            const x = colEdgeX(source, metrics, scroll, c);
            const cw = source.colWidths[c];
            const isActive = sel.mode !== "row" && c >= sel.range.c1 && c <= sel.range.c2;
            if (isActive) {
                ctx.fillStyle = theme.headerActiveBackground;
                ctx.fillRect(x, 0, cw, headerHeight);
            }
            // フィルターの ▼ ボタンがあるときは、ラベルをボタンの左側の中央に置く
            const btn = source.filterEnabled ? filterButtonRect(x, cw, headerHeight) : null;
            const labelW = btn ? cw - FILTER_BUTTON_W - FILTER_BUTTON_RIGHT_GAP : cw;
            // ラベルは「列（ボタンがあればその左側）」の枠でクリップする。収まるときは中央、収まらないときは左揃え
            // （中央揃えのままだと、列より長い文字が左右にはみ出して、隣の列のヘッダにかかってしまう）
            const label = source.columnHeaderLabel(c);
            const pad = 4;
            ctx.save();
            ctx.beginPath();
            ctx.rect(x, 0, labelW, headerHeight);
            ctx.clip();
            ctx.fillStyle = theme.headerTextColor;
            if (ctx.measureText(label).width <= labelW - pad * 2) {
              ctx.fillText(label, snapToDevicePixel(ctx, x + labelW / 2), snapToDevicePixel(ctx, headerHeight / 2 + 1));
            } else {
              ctx.textAlign = "left";
              ctx.fillText(label, snapToDevicePixel(ctx, x + pad), snapToDevicePixel(ctx, headerHeight / 2 + 1));
            }
            ctx.restore();
            if (source.filterEnabled) drawFilterIcon(ctx, theme, btn, x, cw, headerHeight, source.isColumnFiltered(c));
        }
        ctx.strokeStyle = theme.gridLineColor;
        ctx.beginPath();
        ctx.rect(seg.clipStart, 0, seg.clipSize, headerHeight + 1);
        ctx.rect(selX, selY, selWidth, selHeight);
        ctx.clip('evenodd');
        ctx.moveTo(seg.clipStart, headerHeight + 0.5);
        ctx.lineTo(seg.clipStart + seg.clipSize, headerHeight + 0.5);
        // 右端ボーダー
        for (let c = seg.first; c < seg.end && metrics.colOffsets[c] < seg.lastOffset; c++) {
            const x = Math.round(colEdgeX(source, metrics, scroll, c)) + 0.5 + source.colWidths[c];
            ctx.moveTo(x, 0);
            ctx.lineTo(x, headerHeight);
        }
        ctx.stroke();
        ctx.restore();
    }

    // --- 行ヘッダ ---
    ctx.fillStyle = theme.headerBackground;
    ctx.fillRect(0, headerHeight, headerWidth, height - headerHeight);
    for (const seg of f.view.rows) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, seg.clipStart, headerWidth + 1, seg.clipSize);
        ctx.clip();
        ctx.textAlign = "center";
        for (let r = seg.first; r < seg.end && metrics.rowOffsets[r] < seg.lastOffset; r++) {
            const y = rowEdgeY(source, metrics, scroll, r);
            const rh = source.rowHeights[r];
            const isActive = sel.mode !== "col" && r >= sel.range.r1 && r <= sel.range.r2;
            if (isActive) {
                ctx.fillStyle = theme.headerActiveBackground;
                ctx.fillRect(0, y, headerWidth, rh);
            }
            ctx.fillStyle = theme.headerTextColor;
            ctx.fillText(source.rowHeaderLabel(r), snapToDevicePixel(ctx, headerWidth / 2), snapToDevicePixel(ctx, y + rh / 2 + 1));
        }
        ctx.strokeStyle = theme.gridLineColor;
        ctx.beginPath();
        ctx.rect(0, seg.clipStart, headerWidth + 1, seg.clipSize);
        ctx.rect(selX, selY, selWidth, selHeight);
        ctx.clip('evenodd');
        ctx.moveTo(headerWidth + 0.5, seg.clipStart);
        ctx.lineTo(headerWidth + 0.5, seg.clipStart + seg.clipSize);
        for (let r = seg.first; r < seg.end && metrics.rowOffsets[r] < seg.lastOffset; r++) {
            const y = Math.round(rowEdgeY(source, metrics, scroll, r)) + 0.5 + source.rowHeights[r];
            ctx.moveTo(0, y);
            ctx.lineTo(headerWidth, y);
        }
        ctx.stroke();
        ctx.restore();
    }

    // --- 左上コーナー ---
    ctx.fillStyle = theme.headerBackground;
    ctx.fillRect(0, 0, headerWidth, headerHeight);
    ctx.strokeStyle = theme.gridLineColor;
    ctx.strokeRect(0.5, 0.5, headerWidth, headerHeight);
}

/**
 * 列ヘッダの ▼ ボタン。条件が付いている列は、枠付きで色を付けて、どの列が絞り込まれているかが分かるようにする。
 * 列が狭くてボタンを置けないとき（btn が null）でも、条件が付いている列は右上に小さな印だけ出す。
 */
function drawFilterIcon(
  ctx: CanvasRenderingContext2D,
  theme: DrawFrame["theme"],
  btn: FilterButtonRect | null,
  colX: number,
  colWidth: number,
  headerHeight: number,
  filtered: boolean
): void {
  if (!btn) {
    if (!filtered) return;
    ctx.fillStyle = theme.activeCellBorderColor;
    ctx.beginPath();
    ctx.moveTo(colX + colWidth - 8, 3);
    ctx.lineTo(colX + colWidth - 2, 3);
    ctx.lineTo(colX + colWidth - 5, 8);
    ctx.closePath();
    ctx.fill();
    return;
  }
  const cx = btn.x + btn.w / 2;
  const cy = headerHeight / 2 + 1;
  if (filtered) {
    ctx.fillStyle = theme.selectionFill;
    ctx.fillRect(btn.x, btn.y, btn.w, btn.h);
    ctx.strokeStyle = theme.activeCellBorderColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(btn.x) + 0.5, Math.round(btn.y) + 0.5, btn.w - 1, btn.h - 1);
  }
  // 下向きの三角（絞り込み中は、下に縦棒を付けた漏斗の形にする）
  ctx.fillStyle = filtered ? theme.activeCellBorderColor : theme.headerTextColor;
  ctx.beginPath();
  ctx.moveTo(cx - 4, cy - 3);
  ctx.lineTo(cx + 4, cy - 3);
  ctx.lineTo(cx, cy + (filtered ? 1 : 3));
  ctx.closePath();
  ctx.fill();
  if (filtered) ctx.fillRect(cx - 1, cy + 1, 2, 3);
}
