import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { extractSectionMorningDate, parseProseLogs } from '../server/prose.js';

describe('prose log segmentation and date filtering', () => {
  it('extracts shift morning date from multi-date headings', () => {
    expect(
      extractSectionMorningDate(
        'Night of Wed 27 May → morning Thu 28 May (relief cover — system was down)',
        2026
      )
    ).toBe('2026-05-28');

    expect(extractSectionMorningDate('Shift 2026-05-29', 2026)).toBe('2026-05-29');
  });

  it('segments sample night-logs.md verbatim including Simplified Chinese entries', () => {
    const prose = fs.readFileSync(
      path.resolve(process.cwd(), 'data/night-logs.md'),
      'utf-8'
    );
    const parsed = parseProseLogs(prose, '2026-05-29');

    expect(parsed.excludedFutureChunks).toHaveLength(0);
    expect(parsed.hasUndatedChunks).toBe(false);
    expect(parsed.inScopeChunks.length).toBeGreaterThanOrEqual(8);
    expect(parsed.inScopeChunks.every((c) => c.shiftBucket === 'earlier')).toBe(true);

    const chineseSafe = parsed.inScopeChunks.find((c) => c.text.includes('保险箱'));
    expect(chineseSafe).toBeDefined();
    expect(chineseSafe?.text).toContain('208 房的客人');

    const chineseNoShow = parsed.inScopeChunks.find((c) =>
      c.text.includes('312 那个 no-show')
    );
    expect(chineseNoShow).toBeDefined();
  });

  it('excludes prose sections dated after morningDate', () => {
    const prose = fs.readFileSync(
      path.resolve(process.cwd(), 'data/night-logs.md'),
      'utf-8'
    );
    // night-logs.md is morning Thu 28 May -> excluded on Wed 27 May
    const parsed = parseProseLogs(prose, '2026-05-27');
    expect(parsed.inScopeChunks).toHaveLength(0);
    expect(parsed.excludedFutureChunks.length).toBeGreaterThan(0);
  });

  it('flags undated free-text entries rather than dropping them silently', () => {
    const parsed = parseProseLogs(
      '- Room 402 shower drain clogged, guest notified.',
      '2026-05-30'
    );
    expect(parsed.hasUndatedChunks).toBe(true);
    expect(parsed.inScopeChunks).toHaveLength(1);
    expect(parsed.inScopeChunks[0].shiftBucket).toBe('unknown_date');
  });
});
