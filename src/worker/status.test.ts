import { describe, expect, it } from 'vitest';
import type { Lot } from '../lib/domain';
import { nextBatchNumber } from './model';

const lot = (type: string, facts: Record<string, unknown> = {}) => ({ type, facts }) as unknown as Lot;

describe('batch numbers', () => {
  it('starts at 1 and follows the highest number this phone knows', () => {
    expect(nextBatchNumber({ lots: [] })).toBe(1);
    expect(nextBatchNumber({ lots: [lot('batch', { number: 2 }), lot('batch', { number: 5 }), lot('batch')] })).toBe(6);
  });
  it('ignores numbers on anything that is not a batch', () => {
    expect(nextBatchNumber({ lots: [lot('whey', { number: 9 }), lot('batch', { number: 1 })] })).toBe(2);
  });
});
