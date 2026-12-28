export type LogLevel = 'info' | 'warn' | 'error';

export interface LogFields {
  requestId?: string;
  hotelId?: string;
  morningDate?: string;
  stage?: string;
  why?: string;
  [key: string]: unknown;
}

export function logStructured(
  level: LogLevel,
  message: string,
  fields: LogFields = {}
): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    service: 'night-shift-handover',
    message,
    ...fields,
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}
