// QR stickers for packed jars (project lead, Dec 2026). Every jar wears the same shared label; a small sticker printed
// on site tells the batches apart. All jars of one packing get the same sticker: its QR opens that packing's public
// page, and its ID is printed beside it for anyone without a phone. The sticker is drawn once as a picture, so what is
// previewed, printed and saved for a printer's own app is the same image.
import QRCode from 'qrcode';
import type { Lot } from './domain';

/** The ID printed on a jar's sticker: the packing's code, without the mark of a record not yet sent. */
export const jarCode = (lot: Pick<Lot, 'code'>) => lot.code.replace(/^~/, '').toUpperCase();

/** Where the sticker's QR leads: the public page of this packing, on the site the app was opened from. */
export const stickerUrl = (packId: string, origin = location.origin, base = import.meta.env.BASE_URL) =>
  `${origin}${base}p/?t=${encodeURIComponent(packId)}`;

/** Sticker sizes most small label printers take, in millimetres. */
export const stickerSizes = [
  { key: '40x30', width: 40, height: 30 },
  { key: '50x30', width: 50, height: 30 },
] as const;
export type StickerSize = (typeof stickerSizes)[number];
export const sizeOf = (key: string | null | undefined): StickerSize =>
  stickerSizes.find((s) => s.key === key) ?? stickerSizes[0];

export interface StickerText {
  code: string;
  batch: string;
  bestBefore: string;
  bestBeforeLabel: string;
  rtl: boolean;
}

/** Twelve dots a millimetre (about 300 dpi): sharp on office and label printers alike. */
const dots = 12;
const font = (px: number, bold = false) =>
  `${bold ? '700 ' : ''}${Math.round(px)}px "IBM Plex Sans Arabic","IBM Plex Sans",sans-serif`;

/** The largest size up to `max` at which `text` fits in `width`. */
function fitted(ctx: CanvasRenderingContext2D, text: string, width: number, max: number, bold = false) {
  let size = max;
  ctx.font = font(size, bold);
  while (size > 8 && ctx.measureText(text).width > width) ctx.font = font(--size, bold);
  return size;
}

/** Draws one sticker: on a wide sticker the QR sits beside the text, on a narrower one above it. */
export async function drawSticker(url: string, text: StickerText, size: StickerSize) {
  await document.fonts.ready;
  const width = size.width * dots,
    height = size.height * dots,
    margin = 1.5 * dots;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('stickerDrawFailed');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#000';
  ctx.direction = text.rtl ? 'rtl' : 'ltr';
  ctx.textBaseline = 'alphabetic';
  // The QR is drawn module by module, so it stays crisp at any size and needs no image decoding.
  const qr = QRCode.create(url, { errorCorrectionLevel: 'M' });
  const drawQr = (x: number, y: number, side: number) => {
    const count = qr.modules.size,
      quiet = 2,
      cell = side / (count + quiet * 2);
    for (let row = 0; row < count; row++)
      for (let col = 0; col < count; col++)
        if (qr.modules.get(row, col))
          ctx.fillRect(
            Math.floor(x + (col + quiet) * cell),
            Math.floor(y + (row + quiet) * cell),
            Math.ceil(cell),
            Math.ceil(cell),
          );
  };
  // Dates and codes read left to right in either language.
  const date = `⁦${text.bestBefore}⁩`;
  if (size.width - size.height >= 15) {
    // Wide: QR on the start side, then the ID, batch and best-before stacked beside it.
    const side = height - margin * 2;
    const qrX = text.rtl ? width - margin - side : margin;
    drawQr(qrX, margin, side);
    const columnWidth = width - side - margin * 3;
    const x = text.rtl ? width - side - margin * 2 : side + margin * 2;
    ctx.textAlign = text.rtl ? 'right' : 'left';
    const lines: [string, number, boolean][] = [
      [text.code, 3.4 * dots, true],
      [text.batch, 2.8 * dots, false],
      [text.bestBeforeLabel, 2.2 * dots, false],
      [date, 2.8 * dots, true],
    ];
    let y = margin + 3.4 * dots;
    for (const [line, max, bold] of lines) {
      const px = fitted(ctx, line, columnWidth, max, bold);
      ctx.fillText(line, x, y);
      y += px + 1.4 * dots;
    }
  } else {
    // Narrow: QR centred at the top, two lines under it.
    const lineOne = `${text.code} · ${text.batch}`,
      lineTwo = `${text.bestBeforeLabel} ${date}`;
    const textHeight = 6.2 * dots;
    const side = height - margin * 2 - textHeight;
    drawQr((width - side) / 2, margin, side);
    ctx.textAlign = 'center';
    let y = margin + side + 2.8 * dots;
    fitted(ctx, lineOne, width - margin * 2, 2.8 * dots, true);
    ctx.fillText(lineOne, width / 2, y);
    y += 2.9 * dots;
    fitted(ctx, lineTwo, width - margin * 2, 2.4 * dots);
    ctx.fillText(lineTwo, width / 2, y);
  }
  return canvas;
}
