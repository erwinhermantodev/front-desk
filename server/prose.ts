import type { ProseChunk, ShiftBucket } from './types.js';
import { isValidDateOnly } from './time.js';

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function toDateOnly(year: number, month: number, day: number): string | null {
  const s = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return isValidDateOnly(s) ? s : null;
}

/**
 * Extract all calendar dates mentioned in a heading or date line (ISO, "27 May", "May 27 2026", etc.).
 * When a shift heading spans two dates (e.g. "Wed 27 May → morning Thu 28 May"),
 * returns the latest date as the shift's morningDate.
 */
export function extractSectionMorningDate(
  line: string,
  referenceYear: number
): string | null {
  const found: string[] = [];

  // 1. ISO YYYY-MM-DD
  for (const m of line.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    const d = toDateOnly(Number(m[1]), Number(m[2]), Number(m[3]));
    if (d) found.push(d);
  }

  // 2. DD Month [YYYY] (e.g. "27 May", "28 May 2026")
  for (const m of line.matchAll(
    /\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?\b/gi
  )) {
    const day = Number(m[1]);
    const month = MONTHS[m[2].toLowerCase()];
    const year = m[3] ? Number(m[3]) : referenceYear;
    const d = toDateOnly(year, month, day);
    if (d) found.push(d);
  }

  // 3. Month DD[,] [YYYY] (e.g. "May 28", "May 28, 2026")
  for (const m of line.matchAll(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:,?\s+(\d{4}))?\b/gi
  )) {
    const month = MONTHS[m[1].toLowerCase()];
    const day = Number(m[2]);
    const year = m[3] ? Number(m[3]) : referenceYear;
    const d = toDateOnly(year, month, day);
    if (d) found.push(d);
  }

  if (found.length === 0) return null;
  found.sort();
  return found[found.length - 1];
}

function isMarkdownHeading(line: string): boolean {
  return /^#{1,6}\s+/.test(line);
}

function isHorizontalRule(line: string): boolean {
  return /^[-*_]{3,}\s*$/.test(line);
}

function isStandaloneDateHeader(line: string, referenceYear: number): boolean {
  if (line.length > 100) return false;
  if (/^[-*•]\s+/.test(line)) return false;
  // Short line containing a shift/date cue and a parseable date
  const hasCue = /\b(night|shift|morning|log|date)\b|→|->|\d{4}-\d{2}-\d{2}/i.test(line);
  return hasCue && extractSectionMorningDate(line, referenceYear) !== null;
}

function stripBulletPrefix(text: string): string {
  return text.replace(/^(?:[-*•]|\d+[.)])\s+/, '').trim();
}

export interface ProseParseResult {
  inScopeChunks: ProseChunk[];
  excludedFutureChunks: ProseChunk[];
  hasUndatedChunks: boolean;
}

/**
 * Deterministically segments free-text prose logs into verbatim source chunks with stable IDs.
 * Supports Markdown headings, dated shift sections, bullet items, and plain paragraphs.
 * Excludes sections explicitly dated after `morningDate`.
 */
export function parseProseLogs(
  proseText: string,
  morningDate: string
): ProseParseResult {
  const trimmed = proseText.trim();
  if (!trimmed) {
    return {
      inScopeChunks: [],
      excludedFutureChunks: [],
      hasUndatedChunks: false,
    };
  }

  const referenceYear = Number(morningDate.slice(0, 4));
  const lines = proseText.replace(/\r\n/g, '\n').split('\n');

  let currentHeading: string | null = null;
  let currentSectionDate: string | null = null;
  let paragraphLines: string[] = [];
  const rawChunks: Array<{
    text: string;
    sectionHeading: string | null;
    sectionMorningDate: string | null;
  }> = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    const joined = paragraphLines.join('\n').trim();
    paragraphLines = [];
    if (!joined) return;
    // Skip doc-level boilerplate blockquotes before any shift heading
    if (!currentSectionDate && joined.startsWith('>')) return;
    rawChunks.push({
      text: stripBulletPrefix(joined),
      sectionHeading: currentHeading,
      sectionMorningDate: currentSectionDate,
    });
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line || isHorizontalRule(line)) {
      flushParagraph();
      continue;
    }

    if (isMarkdownHeading(line)) {
      flushParagraph();
      const headingText = line.replace(/^#{1,6}\s+/, '').trim();
      const parsedDate = extractSectionMorningDate(headingText, referenceYear);
      // Update section heading; only reset sectionDate when a new dated heading appears
      // or when it's a subheading (##+)
      if (parsedDate) {
        currentHeading = headingText;
        currentSectionDate = parsedDate;
      } else if (/^#{2,6}\s+/.test(line)) {
        currentHeading = headingText;
        currentSectionDate = null;
      }
      continue;
    }

    if (isStandaloneDateHeader(line, referenceYear)) {
      flushParagraph();
      currentHeading = line;
      currentSectionDate = extractSectionMorningDate(line, referenceYear);
      continue;
    }

    // Starting a new bullet starts a new chunk
    if (/^(?:[-*•]|\d+[.)])\s+/.test(line)) {
      flushParagraph();
      paragraphLines.push(line);
      continue;
    }

    paragraphLines.push(line);
  }
  flushParagraph();

  const inScopeChunks: ProseChunk[] = [];
  const excludedFutureChunks: ProseChunk[] = [];
  let hasUndatedChunks = false;

  rawChunks.forEach((raw, idx) => {
    const id = `prose_${String(idx + 1).padStart(3, '0')}`;
    let shiftBucket: ShiftBucket;

    if (raw.sectionMorningDate) {
      if (raw.sectionMorningDate > morningDate) {
        excludedFutureChunks.push({
          id,
          text: raw.text,
          sectionHeading: raw.sectionHeading,
          sectionMorningDate: raw.sectionMorningDate,
          shiftBucket: 'earlier',
        });
        return;
      }
      shiftBucket =
        raw.sectionMorningDate === morningDate ? 'tonight' : 'earlier';
    } else {
      shiftBucket = 'unknown_date';
      hasUndatedChunks = true;
    }

    inScopeChunks.push({
      id,
      text: raw.text,
      sectionHeading: raw.sectionHeading,
      sectionMorningDate: raw.sectionMorningDate,
      shiftBucket,
    });
  });

  return {
    inScopeChunks,
    excludedFutureChunks,
    hasUndatedChunks,
  };
}
