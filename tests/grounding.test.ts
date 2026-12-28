import { describe, it, expect } from 'vitest';
import { verifyAndGroundOutput } from '../server/grounding.js';
import { buildUserPrompt, HandoverGenerationError } from '../server/llm.js';
import { computeShiftWindow } from '../server/time.js';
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
    shiftMorningDate: '2026-05-26',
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
    shiftMorningDate: '2026-05-30',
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

  it('never allows an open/unresolved multi-night or earlier item to be labeled resolved', () => {
    const events: NormalizedEvent[] = [
      {
        id: 'evt_0002',
        timestamp: '2026-05-26T00:20:00+08:00',
        type: 'maintenance',
        room: '112',
        guest: 'Sarah Wong',
        description: 'Aircon not cooling. Room 112 marked OUT OF ORDER.',
        status: 'unresolved',
        epochMs: Date.parse('2026-05-26T00:20:00+08:00'),
        shiftBucket: 'earlier',
        shiftMorningDate: '2026-05-26',
      },
      {
        id: 'evt_0018',
        timestamp: '2026-05-29T23:40:00+08:00',
        type: 'maintenance',
        room: '112',
        guest: null,
        description: 'Compressor part arrived. Vendor repair scheduled Saturday morning. Room 112 remains OUT OF ORDER.',
        status: 'unresolved',
        epochMs: Date.parse('2026-05-29T23:40:00+08:00'),
        shiftBucket: 'tonight',
        shiftMorningDate: '2026-05-30',
      },
      {
        id: 'evt_0017',
        timestamp: '2026-05-29T04:50:00+08:00',
        type: 'early_checkout_request',
        room: '220',
        guest: 'Daniel Foo',
        description: 'Guest leaving 05:30, requested deposit refund and invoice.',
        status: 'pending',
        epochMs: Date.parse('2026-05-29T04:50:00+08:00'),
        shiftBucket: 'earlier',
        shiftMorningDate: '2026-05-29',
      },
    ];

    const result = verifyAndGroundOutput(
      {
        items: [
          {
            text: 'Room 112 compressor part arrived; repair scheduled Saturday morning.',
            priority: 'fyi',
            state: 'newly_resolved', // WRONG: latest evt_0018 is unresolved
            refs: ['evt_0002', 'evt_0018'],
            room: '112',
          },
          {
            text: 'Room 220 early checkout requested at 05:30.',
            priority: 'fyi',
            state: 'newly_resolved', // WRONG: earlier-only pending event must become still_open, NOT resolved_earlier
            refs: ['evt_0017'],
            room: '220',
          },
        ],
        warnings: [],
      },
      events,
      []
    );

    const room112 = result.items.find((i) => i.room === '112');
    const room220 = result.items.find((i) => i.room === '220');
    expect(room112?.state).toBe('still_open');
    expect(room112?.priority).toBe('pending');
    expect(room220?.state).toBe('still_open');
    expect(room220?.priority).toBe('pending');
    expect(result.stateCorrectionsCount).toBe(2);
  });

  it('allows newly_resolved when a later prose entry explicitly resolves an earlier open event', () => {
    const events: NormalizedEvent[] = [
      {
        id: 'evt_0010',
        timestamp: '2026-05-27T02:30:00+08:00',
        type: 'no_show',
        room: '312',
        guest: 'Lim Boon Heng',
        description: 'No-show charge NOT yet charged.',
        status: 'unresolved',
        epochMs: Date.parse('2026-05-27T02:30:00+08:00'),
        shiftBucket: 'earlier',
        shiftMorningDate: '2026-05-27',
      },
    ];
    const prose: ProseChunk[] = [
      {
        id: 'prose_006',
        text: '312 那个 no-show — 我已经按 booking terms 帮他收了一晚的费用了，这件事 settle 了。',
        sectionHeading: 'Night of Wed 27 May → morning Thu 28 May',
        sectionMorningDate: '2026-05-28',
        shiftBucket: 'tonight',
      },
    ];

    const result = verifyAndGroundOutput(
      {
        items: [
          {
            text: 'Room 312 no-show charge was applied overnight per booking terms.',
            priority: 'fyi',
            state: 'newly_resolved',
            refs: ['evt_0010', 'prose_006'],
            room: '312',
          },
        ],
        warnings: [],
      },
      events,
      prose
    );

    expect(result.items[0].state).toBe('newly_resolved');
    expect(result.stateCorrectionsCount).toBe(0);
  });

  it('consolidates duplicate room items, preferring newer reconciled text on superseded threads and combining distinct issues', () => {
    const events: NormalizedEvent[] = [
      {
        id: 'evt_0010',
        timestamp: '2026-05-27T02:30:00+08:00',
        type: 'no_show',
        room: '312',
        guest: 'Lim Boon Heng',
        description: 'Guaranteed booking no-show charge. NOT yet charged.',
        status: 'unresolved',
        epochMs: Date.parse('2026-05-27T02:30:00+08:00'),
        shiftBucket: 'earlier',
        shiftMorningDate: '2026-05-27',
      },
      {
        id: 'evt_0012',
        timestamp: '2026-05-28T23:30:00+08:00',
        type: 'finance_note',
        room: '312',
        guest: 'Lim Boon Heng',
        description: 'Re: the no-show charge applied during Wednesday shift. Guest disputes the charge.',
        status: 'pending',
        epochMs: Date.parse('2026-05-28T23:30:00+08:00'),
        shiftBucket: 'tonight',
        shiftMorningDate: '2026-05-29',
      },
      {
        id: 'evt_0006',
        timestamp: '2026-05-26T23:50:00+08:00',
        type: 'check_in_issue',
        room: '309',
        guest: 'Jaydeep Suthkumar',
        description: 'Booking name did not match passport. Confirm with OTA.',
        status: 'pending',
        epochMs: Date.parse('2026-05-26T23:50:00+08:00'),
        shiftBucket: 'earlier',
        shiftMorningDate: '2026-05-27',
      },
      {
        id: 'evt_0007',
        timestamp: '2026-05-27T00:15:00+08:00',
        type: 'deposit_issue',
        room: '309',
        guest: 'Jaydeep Suthkumar',
        description: 'Card declined for SGD 100 deposit. No deposit collected.',
        status: 'unresolved',
        epochMs: Date.parse('2026-05-27T00:15:00+08:00'),
        shiftBucket: 'earlier',
        shiftMorningDate: '2026-05-27',
      },
    ];

    const result = verifyAndGroundOutput(
      {
        items: [
          {
            text: 'Room 312 no-show charge not yet applied.',
            priority: 'pending',
            state: 'still_open',
            refs: ['evt_0010'],
            room: '312',
          },
          {
            text: 'Room 312 no-show charge was applied Wednesday; guest now disputes it.',
            priority: 'act',
            state: 'still_open',
            refs: ['evt_0012'],
            room: '312',
          },
          {
            text: 'Room 309 OTA booking name mismatch still pending confirmation.',
            priority: 'pending',
            state: 'still_open',
            refs: ['evt_0006'],
            room: '309',
          },
          {
            text: 'Room 309 SGD 100 deposit still uncollected.',
            priority: 'act',
            state: 'still_open',
            refs: ['evt_0007'],
            room: '309',
          },
        ],
        warnings: [],
      },
      events,
      []
    );

    const room312Items = result.items.filter((i) => i.room === '312');
    const room309Items = result.items.filter((i) => i.room === '309');

    expect(room312Items).toHaveLength(1);
    expect(room312Items[0].text).not.toMatch(/not yet applied/i);
    expect(room312Items[0].text).toMatch(/disputes/i);
    expect(room312Items[0].refs).toEqual(expect.arrayContaining(['evt_0010', 'evt_0012']));

    expect(room309Items).toHaveLength(1);
    expect(room309Items[0].text).toMatch(/deposit/i);
    expect(room309Items[0].text).toMatch(/OTA/i);
    expect(room309Items[0].refs).toEqual(expect.arrayContaining(['evt_0006', 'evt_0007']));
    expect(result.mergedDuplicateRoomsCount).toBe(2);
  });

  it('deterministically recovers an omitted earlier null-room guest complaint while skipping resolved threads', () => {
    const events: NormalizedEvent[] = [
      {
        id: 'evt_0008',
        timestamp: '2026-05-27T01:40:00+08:00',
        type: 'facilities',
        room: null,
        guest: null,
        description: 'Water leak in 2nd floor corridor near room 215. Needs follow-up.',
        status: 'unresolved',
        epochMs: Date.parse('2026-05-27T01:40:00+08:00'),
        shiftBucket: 'earlier',
        shiftMorningDate: '2026-05-27',
      },
      {
        id: 'evt_0013',
        timestamp: '2026-05-29T00:10:00+08:00',
        type: 'facilities',
        room: null,
        guest: null,
        description: 'Update on 2nd floor corridor leak near room 215: leak stopped, mopped and dry. Resolved.',
        status: 'resolved',
        epochMs: Date.parse('2026-05-29T00:10:00+08:00'),
        shiftBucket: 'earlier',
        shiftMorningDate: '2026-05-29',
      },
      {
        id: 'evt_0015',
        timestamp: '2026-05-29T02:15:00+08:00',
        type: 'complaint',
        room: null,
        guest: null,
        description: 'guest angry abt breakfast, said someone promised 6am opening, kitchen not open',
        status: 'unresolved',
        epochMs: Date.parse('2026-05-29T02:15:00+08:00'),
        shiftBucket: 'earlier',
        shiftMorningDate: '2026-05-29',
      },
      {
        id: 'evt_0023',
        timestamp: '2026-05-30T03:50:00+08:00',
        type: 'damage_report',
        room: '226',
        guest: 'Marcus Tan',
        description: 'Cracked basin found.',
        status: 'pending',
        epochMs: Date.parse('2026-05-30T03:50:00+08:00'),
        shiftBucket: 'tonight',
        shiftMorningDate: '2026-05-30',
      },
    ];

    const result = verifyAndGroundOutput(
      {
        items: [
          {
            text: 'Room 226 cracked basin damage fee awaiting photos and manager approval.',
            priority: 'pending',
            state: 'new_tonight',
            refs: ['evt_0023'],
            room: '226',
          },
        ],
        warnings: [],
      },
      events,
      []
    );

    // evt_0015 was omitted by the model -> deterministically recovered!
    const breakfastItem = result.items.find((i) => i.refs.includes('evt_0015'));
    expect(breakfastItem).toBeDefined();
    expect(breakfastItem?.state).toBe('still_open');
    expect(breakfastItem?.priority).toBe('pending');
    expect(result.sources.evt_0015.text).toContain('breakfast');

    // evt_0008 was superseded by resolved evt_0013 -> NOT falsely recovered!
    expect(result.items.find((i) => i.refs.includes('evt_0008'))).toBeUndefined();
    expect(result.recoveredOpenEventsCount).toBe(1);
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

  it('warns and recovers if a tonight open/pending structured event in scope was omitted', () => {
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
        shiftMorningDate: '2026-05-30',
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
    expect(result.items.some((i) => i.refs.includes('evt_tonight_open'))).toBe(true);
    expect(result.citedProseChunkCount).toBe(1);
    expect(result.uncitedProseChunkIds).toEqual([]);
  });

  it('builds chronological user prompt interleaving prose between earlier and later structured events', () => {
    const events: NormalizedEvent[] = [
      {
        id: 'evt_0010',
        timestamp: '2026-05-27T02:30:00+08:00',
        type: 'no_show',
        room: '312',
        guest: 'Lim Boon Heng',
        description: 'NOT yet charged.',
        status: 'unresolved',
        epochMs: Date.parse('2026-05-27T02:30:00+08:00'),
        shiftBucket: 'earlier',
        shiftMorningDate: '2026-05-27',
      },
      {
        id: 'evt_0012',
        timestamp: '2026-05-28T23:30:00+08:00',
        type: 'finance_note',
        room: '312',
        guest: 'Lim Boon Heng',
        description: 'Guest disputes the no-show charge.',
        status: 'pending',
        epochMs: Date.parse('2026-05-28T23:30:00+08:00'),
        shiftBucket: 'tonight',
        shiftMorningDate: '2026-05-29',
      },
    ];
    const prose: ProseChunk[] = [
      {
        id: 'prose_006',
        text: '312 那个 no-show — 已收了一晚费用',
        sectionHeading: 'Night of Wed 27 May → morning Thu 28 May',
        sectionMorningDate: '2026-05-28',
        shiftBucket: 'earlier',
      },
    ];

    const prompt = buildUserPrompt({
      hotel: { id: 'lumen-sg', name: 'Lumen Boutique Hotel', timezone: '+08:00' },
      window: computeShiftWindow('2026-05-29', '+08:00'),
      events,
      proseChunks: prose,
    });

    const idx10 = prompt.indexOf('"evt_0010"');
    const idxProse = prompt.indexOf('"prose_006"');
    const idx12 = prompt.indexOf('"evt_0012"');
    expect(idx10).toBeGreaterThan(-1);
    expect(idxProse).toBeGreaterThan(idx10);
    expect(idx12).toBeGreaterThan(idxProse);
  });

  it('reconciles a stale still_open item when a later resolved structured event closes the thread', () => {
    const events: NormalizedEvent[] = [
      {
        id: 'evt_0008',
        timestamp: '2026-05-27T01:40:00+08:00',
        type: 'facilities',
        room: null,
        guest: null,
        description: 'Water leak in 2nd floor corridor near room 215. Needs follow-up.',
        status: 'unresolved',
        epochMs: Date.parse('2026-05-27T01:40:00+08:00'),
        shiftBucket: 'earlier',
        shiftMorningDate: '2026-05-27',
      },
      {
        id: 'evt_0013',
        timestamp: '2026-05-29T00:10:00+08:00',
        type: 'facilities',
        room: null,
        guest: null,
        description: 'Update on the 2nd floor corridor leak near room 215: building management attended, leak stopped, area mopped and dry. Resolved.',
        status: 'resolved',
        epochMs: Date.parse('2026-05-29T00:10:00+08:00'),
        shiftBucket: 'earlier',
        shiftMorningDate: '2026-05-29',
      },
    ];
    const prose: ProseChunk[] = [
      {
        id: 'prose_005',
        text: 'The leak in the 2nd floor corridor (near 215) got worse tonight — still not fixed.',
        sectionHeading: 'Night of Wed 27 May → morning Thu 28 May',
        sectionMorningDate: '2026-05-28',
        shiftBucket: 'earlier',
      },
    ];

    const result = verifyAndGroundOutput(
      {
        items: [
          {
            text: '2nd floor corridor leak near 215 worsened overnight; still not fixed.',
            priority: 'act',
            state: 'still_open',
            refs: ['evt_0008', 'prose_005'], // Model missed evt_0013!
            room: null,
          },
        ],
        warnings: [],
      },
      events,
      prose
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0].state).toBe('resolved_earlier');
    expect(result.items[0].priority).toBe('fyi');
    expect(result.items[0].refs).toEqual(['evt_0008', 'prose_005', 'evt_0013']);
    expect(result.items[0].text).toMatch(/leak stopped/i);
    expect(result.resolvedThreadCorrectionsCount).toBe(1);
  });
});
