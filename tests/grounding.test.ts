import { describe, it, expect } from 'vitest';
import { verifyAndGroundOutput } from '../server/grounding.js';
import { HandoverGenerationError } from '../server/llm.js';
import type { NormalizedEvent, ProseChunk } from '../server/types.js';

const sampleEvents: NormalizedEvent[] = [
  {
    id: 'evt_earlier',
    timestamp: '2026-05-26T00:20:00+08:00',
    type: 'maintenance',
    room: '112',
    guest: 'Sarah Wong',
    description: 'Aircon not cooling. Room 112 marked OUT OF ORDER.',
    status: 'unresolved',
    epochMs: Date.parse('2026-05-26T00:20:00+08:00'),
    shiftBucket: 'earlier',
  },
  {
    id: 'evt_tonight',
    timestamp: '2026-05-30T04:10:00+08:00',
    type: 'finance_note',
    room: '230',
    guest: 'Hannah Lim',
    description: 'Prepaid in full; deposit waived. Do not charge deposit.',
    status: 'resolved',
    epochMs: Date.parse('2026-05-30T04:10:00+08:00'),
    shiftBucket: 'tonight',
  },
];

const sampleProse: ProseChunk[] = [
  {
    id: 'prose_001',
    text: '208 房的客人保险箱打不开',
    sectionHeading: 'Night of Wed 27 May → morning Thu 28 May',
    sectionMorningDate: '2026-05-28',
    shiftBucket: 'earlier',
  },
];

describe('verifyAndGroundOutput', () => {
  it('strips invalid refs, drops ungrounded items, and populates verbatim sources', () => {
    const result = verifyAndGroundOutput(
      {
        items: [
          {
            text: 'Room 112 aircon OOO.',
            priority: 'act',
            state: 'still_open',
            refs: ['evt_earlier', 'evt_hallucinated'],
          },
          {
            text: 'Completely invented claim with no real ref.',
            priority: 'act',
            state: 'new_tonight',
            refs: ['evt_does_not_exist'],
          },
        ],
        warnings: [],
      },
      sampleEvents,
      sampleProse
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0].refs).toEqual(['evt_earlier']);
    expect(result.sources.evt_earlier.text).toBe(sampleEvents[0].description);
    expect(result.sources.evt_hallucinated).toBeUndefined();
    expect(result.strippedRefsCount).toBe(2);
    expect(result.droppedItemsCount).toBe(1);
  });

  it('enforces deterministic shift-bucket state invariants', () => {
    const result = verifyAndGroundOutput(
      {
        items: [
          {
            text: 'Room 208 safe locked.',
            priority: 'act',
            state: 'new_tonight', // WRONG: prose_001 is earlier-only
            refs: ['prose_001'],
          },
          {
            text: 'Room 230 prepaid deposit waived.',
            priority: 'fyi',
            state: 'newly_resolved', // WRONG: evt_tonight is tonight-only
            refs: ['evt_tonight'],
          },
          {
            text: 'Room 112 aircon OOO.',
            priority: 'pending',
            state: 'still_open',
            refs: ['evt_earlier'],
          },
        ],
        warnings: [],
      },
      sampleEvents,
      sampleProse
    );

    const safeItem = result.items.find((i) => i.refs.includes('prose_001'));
    const waivedItem = result.items.find((i) => i.refs.includes('evt_tonight'));
    expect(safeItem?.state).toBe('still_open');
    expect(waivedItem?.state).toBe('new_tonight');
    expect(result.stateCorrectionsCount).toBe(2);
  });

  it('fails closed if prompt injection wipes out open events into an empty handover', () => {
    expect(() =>
      verifyAndGroundOutput({ items: [], warnings: [] }, sampleEvents, sampleProse)
    ).toThrow(HandoverGenerationError);
  });

  it('deterministically corrects misattributed room metadata from cited structured events', () => {
    const result = verifyAndGroundOutput(
      {
        items: [
          {
            text: 'Room 112 aircon remains OOO.',
            priority: 'act',
            state: 'still_open',
            refs: ['evt_earlier'],
            room: '999', // LLM hallucinated wrong room badge; evt_earlier is room 112
          },
        ],
        warnings: [],
      },
      sampleEvents,
      sampleProse
    );

    expect(result.items[0].room).toBe('112');
  });

  it('warns if a tonight open/pending structured event in scope was omitted', () => {
    const eventsWithTonightOpen: NormalizedEvent[] = [
      ...sampleEvents,
      {
        id: 'evt_tonight_open',
        timestamp: '2026-05-30T03:00:00+08:00',
        type: 'damage_report',
        room: '226',
        guest: 'Marcus Tan',
        description: 'Cracked basin found.',
        status: 'pending',
        epochMs: Date.parse('2026-05-30T03:00:00+08:00'),
        shiftBucket: 'tonight',
      },
    ];

    const result = verifyAndGroundOutput(
      {
        items: [
          {
            text: 'Room 208 safe locked.',
            priority: 'act',
            state: 'still_open',
            refs: ['prose_001'],
          },
        ],
        warnings: [],
      },
      eventsWithTonightOpen,
      sampleProse
    );

    expect(result.uncitedOpenEventIds).toContain('evt_tonight_open');
    expect(result.warnings.some((w) => w.includes('evt_tonight_open'))).toBe(true);
    expect(result.citedProseChunkCount).toBe(1);
    expect(result.uncitedProseChunkIds).toEqual([]);
  });
});
