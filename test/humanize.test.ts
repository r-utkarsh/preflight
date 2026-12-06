import { describe, expect, it } from 'vitest';
import { humanDuration } from '../src/engine/humanize';

describe('humanDuration', () => {
  it('uses the largest sensible unit', () => {
    expect(humanDuration(0)).toBe('today');
    expect(humanDuration(1)).toBe('1 day');
    expect(humanDuration(6)).toBe('6 days');
    expect(humanDuration(13)).toBe('13 days');
    expect(humanDuration(14)).toBe('2 weeks');
    expect(humanDuration(59)).toBe('8 weeks');
    expect(humanDuration(60)).toBe('2 months');
    expect(humanDuration(303)).toBe('10 months');
    expect(humanDuration(365)).toBe('1 year');
    expect(humanDuration(1297)).toBe('3 years');
  });
});
