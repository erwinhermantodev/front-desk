import type {
  HandoverResponse,
  HotelInfo,
  RawEvent,
  SampleDataResponse,
} from './types';

export class ApiError extends Error {
  public readonly status: number;
  public readonly requestId?: string;
  public readonly details?: Array<{ path: string; message: string }>;

  constructor(
    message: string,
    status: number,
    requestId?: string,
    details?: Array<{ path: string; message: string }>
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.requestId = requestId;
    this.details = details;
  }
}

export async function fetchSampleData(
  signal?: AbortSignal
): Promise<SampleDataResponse> {
  const res = await fetch('/api/sample-data', { signal });
  if (!res.ok) {
    throw new ApiError(`Failed to load sample data (HTTP ${res.status})`, res.status);
  }
  return (await res.json()) as SampleDataResponse;
}

export async function fetchHandover(
  payload: {
    hotel: HotelInfo;
    events: RawEvent[];
    proseText: string;
    morningDate: string;
  },
  signal?: AbortSignal
): Promise<HandoverResponse> {
  const res = await fetch('/handover', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  const body = (await res.json().catch(() => null)) as
    | (HandoverResponse & {
        error?: string;
        message?: string;
        requestId?: string;
        details?: Array<{ path: string; message: string }>;
      })
    | null;

  if (!res.ok) {
    const msg =
      body?.message ||
      body?.error ||
      `Handover request failed with HTTP ${res.status}`;
    throw new ApiError(msg, res.status, body?.requestId, body?.details);
  }

  if (!body) {
    throw new ApiError('Server returned an empty response', res.status);
  }

  return body;
}
