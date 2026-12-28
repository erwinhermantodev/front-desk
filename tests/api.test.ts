import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { describe, it, expect, vi } from 'vitest';
import { createApp } from '../server/app.js';
import {
  HandoverGenerationError,
  type LlmProvider,
  type LlmSynthesisInput,
  type RawLlmOutput,
} from '../server/llm.js';

const sampleHotel = {
  id: 'lumen-sg',
  name: 'Lumen Boutique Hotel',
  timezone: '+08:00',
};

describe('POST /handover API contract', () => {
  it('returns 400 for malformed JSON', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/handover')
      .set('Content-Type', 'application/json')
      .send('{ bad json');

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/malformed json/i);
  });

  it('returns 400 for invalid morningDate, invalid timestamp, or bad field types', async () => {
    const app = createApp();

    const badDate = await request(app).post('/handover').send({
      hotel: sampleHotel,
      events: [],
      proseText: '',
      morningDate: '2026-02-30',
    });
    expect(badDate.status).toBe(400);

    const badTimestamp = await request(app).post('/handover').send({
      hotel: sampleHotel,
      events: [
        {
          id: 'evt_1',
          timestamp: 'not-a-timestamp',
          type: 'note',
          description: 'hi',
          status: 'resolved',
        },
      ],
      proseText: '',
      morningDate: '2026-05-30',
    });
    expect(badTimestamp.status).toBe(400);

    const badTypes = await request(app).post('/handover').send({
      hotel: sampleHotel,
      events: 'not-an-array',
      proseText: 123,
      morningDate: '2026-05-30',
    });
    expect(badTypes.status).toBe(400);
  });

  it('returns warning (not all clear) for an empty feed without calling the LLM', async () => {
    const generateHandover = vi.fn();
    const mockProvider: LlmProvider = {
      modelName: 'mock-model',
      generateHandover,
    };
    const app = createApp({ llmProvider: mockProvider });

    const res = await request(app).post('/handover').send({
      hotel: sampleHotel,
      events: [],
      proseText: '',
      morningDate: '2026-05-30',
    });

    expect(res.status).toBe(200);
    expect(res.body.morningDate).toBe('2026-05-30');
    expect(res.body.items).toEqual([]);
    expect(res.body.sources).toEqual({});
    expect(res.body.warnings).toContain('No input received; verify the feed.');
    expect(generateHandover).not.toHaveBeenCalled();
  });

  it('returns non-success 502 when LLM generation fails (never an empty valid handover)', async () => {
    const failingProvider: LlmProvider = {
      modelName: 'mock-failing',
      async generateHandover(): Promise<RawLlmOutput> {
        throw new HandoverGenerationError('Upstream provider unavailable', 502);
      },
    };
    const app = createApp({ llmProvider: failingProvider });

    const res = await request(app).post('/handover').send({
      hotel: sampleHotel,
      events: [
        {
          id: 'evt_1',
          timestamp: '2026-05-30T01:00:00+08:00',
          type: 'incident',
          description: 'Power outage on floor 3',
          status: 'unresolved',
        },
      ],
      proseText: '',
      morningDate: '2026-05-30',
    });

    expect(res.status).toBe(502);
    expect(res.body.error).toBe('Handover generation failed');
    expect(res.body.items).toBeUndefined();
  });

  it('excludes future event evt_0014 on morningDate 2026-05-29 before invoking the LLM', async () => {
    const rawEvents = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'data/events.json'), 'utf-8')
    );
    const proseText = fs.readFileSync(
      path.resolve(process.cwd(), 'data/night-logs.md'),
      'utf-8'
    );

    let capturedInput: LlmSynthesisInput | null = null;
    const spyProvider: LlmProvider = {
      modelName: 'spy-model',
      async generateHandover(input): Promise<RawLlmOutput> {
        capturedInput = input;
        return {
          items: [
            {
              text: 'Corridor leak near 215 resolved by building management.',
              priority: 'fyi',
              state: 'newly_resolved',
              refs: ['evt_0008', 'prose_005', 'evt_0013'],
            },
          ],
          warnings: [],
        };
      },
    };

    const app = createApp({ llmProvider: spyProvider });
    const res = await request(app).post('/handover').send({
      hotel: rawEvents.hotel,
      events: rawEvents.events,
      proseText,
      morningDate: '2026-05-29',
    });

    expect(res.status).toBe(200);
    expect(capturedInput).not.toBeNull();
    const sentIds = capturedInput!.events.map((e) => e.id);
    expect(sentIds).not.toContain('evt_0014'); // 2026-05-30T00:45+08:00 excluded!
    expect(sentIds).toContain('evt_0024'); // 2026-05-26T23:25+08:00 included!
    expect(sentIds).toContain('evt_0013');
    expect(res.body.meta.eventsExcludedFuture).toBe(9);
  });
});
