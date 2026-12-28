import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createApp } from './app.js';
import { logStructured } from './logger.js';

const PORT = Number(process.env.PORT ?? 3001);
const app = createApp();

// Serve built React SPA when dist/ exists
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/handover') {
      next();
      return;
    }
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.listen(PORT, () => {
  logStructured('info', 'Server listening', {
    stage: 'startup',
    port: PORT,
    model: process.env.OPENROUTER_MODEL ?? 'nvidia/nemotron-3.5-super-vl:free',
  });
});
