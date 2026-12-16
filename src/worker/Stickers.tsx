// QR stickers for one packing (project lead, Dec 2026): one per jar, stuck on the shared label, so jars of different
// batches never get mixed up and no batch needs its own pre-printed labels. Printed from the phone or computer onto
// sticker paper, or saved as a picture for a sticker printer that comes with its own app.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Download, Printer, QrCode } from 'lucide-react';
import type { Snapshot } from '../lib/data';
import type { Lot } from '../lib/domain';
import { drawSticker, jarCode, sizeOf, stickerSizes, stickerUrl, type StickerSize } from '../lib/stickers';
import { NumberInput } from '../simple/ui';
import { useWorkerText } from './copy';
import { batchOfPack, useWorkerNames } from './status';

const sizeKey = 'wise-sticker-size';
const most = 500;

/** "2027-06-14" as 14/06/2027, the way dates are written on packs in Lebanon. */
const dayText = (value: unknown) => {
  const [year, month, day] = String(value ?? '').split('-');
  return year && month && day ? `${day}/${month}/${year}` : '';
};

export function Stickers({ data, lot }: { data: Snapshot; lot: Lot }) {
  const { w, arabic } = useWorkerText();
  const name = useWorkerNames();
  const navigate = useNavigate();
  const batch = batchOfPack(data, lot);
  const [size, setSize] = useState<StickerSize>(() => sizeOf(localStorage.getItem(sizeKey)));
  const [count, setCount] = useState<number | undefined>(lot.initial_quantity ?? undefined);
  const [picture, setPicture] = useState<{ url: string; blob: Blob } | null>(null);
  const [failed, setFailed] = useState(false);
  const code = jarCode(lot);
  const how = count ?? 0;
  const valid = Number.isInteger(how) && how > 0 && how <= most;
  const bestBeforeLabel = w('bestBeforeLabel');
  const batchName = batch ? name(batch) : '';
  const bestBefore = dayText(lot.facts.best_before);

  useEffect(() => {
    let gone = false;
    let made = '';
    void drawSticker(stickerUrl(lot.id), { code, batch: batchName, bestBefore, bestBeforeLabel, rtl: arabic }, size)
      .then(
        (canvas) =>
          new Promise<Blob>((resolve, reject) =>
            canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('stickerDrawFailed'))), 'image/png'),
          ),
      )
      .then((blob) => {
        made = URL.createObjectURL(blob);
        if (gone) URL.revokeObjectURL(made);
        else setPicture({ url: made, blob });
      })
      .catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [lot.id, code, batchName, bestBefore, bestBeforeLabel, size, arabic]);

  function choose(next: StickerSize) {
    localStorage.setItem(sizeKey, next.key);
    setPicture(null);
    setSize(next);
  }

  async function save() {
    if (!picture) return;
    const file = new File([picture.blob], `wise-sticker-${code}.png`, { type: 'image/png' });
    // On a phone, sharing hands the picture straight to the sticker printer's app; elsewhere it is downloaded.
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: code });
        return;
      } catch (error) {
        if ((error as Error).name === 'AbortError') return;
      }
    }
    const link = document.createElement('a');
    link.href = picture.url;
    link.download = file.name;
    link.click();
  }

  return (
    <main className="w-main w-narrow q-page">
      <button className="w-back" onClick={() => void navigate(batch ? `/batch/${batch.id}/pack` : '/stock')}>
        <ArrowLeft className="s-flip" size={20} />
        {batch ? batchName : w('stockTab')}
      </button>
      <h1>{w('stickersTitle')}</h1>
      <p className="w-subtitle">{w('stickersNote')}</p>
      <section className="b-card q-card">
        <figure className="q-preview" style={{ aspectRatio: `${size.width} / ${size.height}` }}>
          {picture ? (
            <img src={picture.url} alt={w('stickerAlt', { code })} />
          ) : failed ? (
            <p className="w-error">{w('stickerFailed')}</p>
          ) : (
            <QrCode className="q-wait" size={48} aria-hidden="true" />
          )}
        </figure>
        <p className="q-code">
          <span>{w('jarId')}</span>
          <bdi dir="ltr">{code}</bdi>
        </p>
        <fieldset className="q-sizes">
          <legend className="s-field-label">{w('stickerSize')}</legend>
          <div role="radiogroup" aria-label={w('stickerSize')}>
            {stickerSizes.map((option) => (
              <button
                key={option.key}
                role="radio"
                aria-checked={option.key === size.key}
                onClick={() => choose(option)}
              >
                <i
                  aria-hidden="true"
                  style={{ width: `${option.width * 0.9}px`, height: `${option.height * 0.9}px` }}
                />
                <bdi dir="ltr">
                  {option.width} × {option.height} mm
                </bdi>
              </button>
            ))}
          </div>
        </fieldset>
        <NumberInput label={w('stickerCount')} value={count} onChange={setCount} autoFocus={false} />
        {!valid && count !== undefined && (
          <p className="w-error" role="alert">
            {w('stickerCountRange', { most })}
          </p>
        )}
        <button className="w-primary" disabled={!picture || !valid} onClick={() => window.print()}>
          <Printer size={20} />
          {w('printStickers', { count: valid ? how : '' })}
        </button>
        <button className="w-secondary" disabled={!picture} onClick={() => void save()}>
          <Download size={20} />
          {w('saveSticker')}
        </button>
        <p className="b-meta">{w('saveStickerNote')}</p>
      </section>
      {picture &&
        valid &&
        createPortal(
          <div className="q-sheet" aria-hidden="true">
            <style>{`@page { size: ${size.width}mm ${size.height}mm; margin: 0; }`}</style>
            {Array.from({ length: how }, (_, i) => (
              <img key={i} src={picture.url} alt="" style={{ width: `${size.width}mm`, height: `${size.height}mm` }} />
            ))}
          </div>,
          document.body,
        )}
    </main>
  );
}
