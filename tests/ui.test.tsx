// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { HandoverItemCard } from '../src/components/HandoverItemCard';
import { App } from '../src/App';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Browser UI safety and resilience', () => {
  it('renders source text containing raw HTML safely without executing or injecting elements (XSS)', () => {
    const maliciousSource =
      '<img src="x" onerror="window.__xss=true" /><script>window.__xss=true</script><b>Bold guest note</b>';

    const { container } = render(
      <HandoverItemCard
        item={{
          text: 'Suspicious guest note in Room 214 awaiting review.',
          priority: 'pending',
          state: 'new_tonight',
          refs: ['evt_xss'],
          room: '214',
        }}
        sources={{
          evt_xss: {
            text: maliciousSource,
            kind: 'event',
            timestamp: '2026-05-30T02:55:00+08:00',
          },
        }}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /inspect evidence/i }));

    // Verbatim HTML string appears literally as text
    expect(screen.getByText(maliciousSource)).toBeInTheDocument();
    // Zero injected <img>, <script>, or <b> nodes inside the evidence panel
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('.evidence-entry__text b')).toBeNull();
  });

  it('shows loading, then error state on failure, and recovers on Retry click', async () => {
    const samplePayload = {
      hotel: { id: 'lumen-sg', name: 'Lumen Boutique Hotel', timezone: '+08:00' },
      events: [
        {
          id: 'evt_1',
          timestamp: '2026-05-30T01:00:00+08:00',
          type: 'maintenance',
          room: '112',
          guest: null,
          description: 'Aircon OOO',
          status: 'unresolved',
        },
      ],
      proseText: '',
      suggestedDates: ['2026-05-29', '2026-05-30'],
    };

    let handoverCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/sample-data') {
          return new Response(JSON.stringify(samplePayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        handoverCalls += 1;
        if (handoverCalls === 1) {
          return new Response(
            JSON.stringify({
              error: 'Handover generation failed',
              message: 'Upstream OpenRouter timeout',
              requestId: 'req-fail-123',
            }),
            { status: 502, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            morningDate: '2026-05-30',
            items: [
              {
                text: 'Room 112 aircon remains OOO.',
                priority: 'act',
                state: 'still_open',
                refs: ['evt_1'],
                room: '112',
              },
            ],
            sources: {
              evt_1: {
                text: 'Aircon OOO',
                kind: 'event',
                timestamp: '2026-05-30T01:00:00+08:00',
              },
            },
            warnings: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );

    render(<App />);

    // First call fails -> error banner + Retry button shown
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    expect(screen.getByText(/upstream openrouter timeout/i)).toBeInTheDocument();

    // Clicking Retry succeeds and renders the handover item
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.getByText(/room 112 aircon remains ooo/i)).toBeInTheDocument();
    });
    expect(handoverCalls).toBe(2);
  });
});
