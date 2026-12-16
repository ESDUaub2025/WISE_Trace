import { describe, expect, it } from 'vitest';
import { jarCode, sizeOf, stickerUrl } from './stickers';

describe('QR stickers', () => {
  it('prints the packing code without the not-yet-sent mark, easy to read aloud', () => {
    expect(jarCode({ code: '~PK-3f9a2c' })).toBe('PK-3F9A2C');
    expect(jarCode({ code: 'PK-2026-0012' })).toBe('PK-2026-0012');
  });
  it("leads to the packing's public page on the site the app runs from", () => {
    expect(stickerUrl('abc-123', 'https://example.org', '/WISE_Trace/')).toBe(
      'https://example.org/WISE_Trace/p/?t=abc-123',
    );
  });
  it('falls back to the usual sticker size', () => {
    expect(sizeOf('50x30')).toMatchObject({ width: 50, height: 30 });
    expect(sizeOf('nonsense')).toMatchObject({ width: 40, height: 30 });
    expect(sizeOf(null)).toMatchObject({ width: 40, height: 30 });
  });
});
