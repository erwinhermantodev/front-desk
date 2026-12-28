import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { validateHandoverRequest } from './validation.js';
import { generateHandoverReport } from './handoverService.js';
import {
  HandoverGenerationError,
  type LlmProvider,
  OpenRouterLlmProvider,
} from './llm.js';
import { logStructured } from './logger.js';

export interface CreateAppOptions {
  llmProvider?: LlmProvider;
  dataDir?: string;
}

export function createApp(options: CreateAppOptions = {}): express.Express {
  const app = express();
  const dataDir = options.dataDir ?? path.resolve(process.cwd(), 'data');

  app.use(express.json({ limit: '2mb' }));

  // Handle malformed JSON bodies cleanly with 400
  app.use(
    (
      err: unknown,
      req: Request,
      res: Response,
      next: NextFunction
    ): void => {
      if (
        err instanceof SyntaxError &&
        'status' in err &&
        (err as { status?: number }).status === 400
      ) {
        const requestId = crypto.randomUUID();
        logStructured('warn', 'Malformed JSON request rejected', {
          requestId,
          stage: 'parse_json',
          path: req.path,
          why: err.message,
        });
        res.status(400).json({
          error: 'Malformed JSON in request body',
          requestId,
        });
        return;
      }
      next(err);
    }
  );

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'vouch-night-shift-handover',
      model: process.env.OPENROUTER_MODEL ?? 'nvidia/nemotron-3.5-super-vl:free',
    });
  });

  app.get('/api/sample-data', (_req, res) => {
    try {
      const eventsPath = path.join(dataDir, 'events.json');
      const prosePath = path.join(dataDir, 'night-logs.md');
      const eventsFile = JSON.parse(fs.readFileSync(eventsPath, 'utf-8')) as {
        hotel: { id: string; name: string; timezone: string; rooms?: number };
        events: unknown[];
      };
      const proseText = fs.readFileSync(prosePath, 'utf-8');

      res.json({
        hotel: eventsFile.hotel,
        events: eventsFile.events,
        proseText,
        suggestedDates: ['2026-05-26', '2026-05-27', '2026-05-28', '2026-05-29', '2026-05-30'],
      });
    } catch (err) {
      logStructured('error', 'Failed to load sample dataset', {
        stage: 'sample_data',
        why: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ error: 'Unable to load sample hotel data' });
    }
  });

  app.post('/handover', async (req, res) => {
    const requestId = crypto.randomUUID();
    const validation = validateHandoverRequest(req.body);

    if (!validation.ok) {
      const maybeHotelId =
        req.body && typeof req.body === 'object' && req.body.hotel?.id
          ? String(req.body.hotel.id)
          : undefined;
      const maybeMorningDate =
        req.body && typeof req.body === 'object' && req.body.morningDate
          ? String(req.body.morningDate)
          : undefined;

      logStructured('warn', 'Validation failed for handover request', {
        requestId,
        hotelId: maybeHotelId,
        morningDate: maybeMorningDate,
        stage: 'validate',
        why: validation.details.map((d) => `${d.path || 'body'}: ${d.message}`).join('; '),
      });

      res.status(400).json({
        error: validation.error,
        details: validation.details,
        requestId,
      });
      return;
    }

    const provider = options.llmProvider ?? new OpenRouterLlmProvider();

    try {
      const result = await generateHandoverReport(
        validation.data,
        provider,
        requestId
      );
      res.status(200).json(result);
    } catch (err) {
      const statusCode =
        err instanceof HandoverGenerationError ? err.statusCode : 500;
      const causeCode =
        err instanceof HandoverGenerationError ? err.causeCode : 'INTERNAL_ERROR';
      const message =
        err instanceof Error ? err.message : 'Unexpected handover generation error';

      logStructured('error', 'Handover generation failed', {
        requestId,
        hotelId: validation.data.hotel.id,
        morningDate: validation.data.morningDate,
        stage: 'generate',
        causeCode,
        statusCode,
        why: message,
      });

      res.status(statusCode).json({
        error: 'Handover generation failed',
        code: causeCode,
        message,
        requestId,
      });
    }
  });

  return app;
}
