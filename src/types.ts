export type Priority = 'act' | 'pending' | 'fyi';

export type ItemState =
  | 'still_open'
  | 'newly_resolved'
  | 'new_tonight'
  | 'resolved_earlier';

export interface HotelInfo {
  id: string;
  name: string;
  timezone: string;
  rooms?: number;
}

export interface RawEvent {
  id: string;
  timestamp: string;
  type: string;
  room?: string | null;
  guest?: string | null;
  description: string;
  status: string;
}

export interface SampleDataResponse {
  hotel: HotelInfo;
  events: RawEvent[];
  proseText: string;
  suggestedDates: string[];
}

export interface HandoverItem {
  text: string;
  priority: Priority;
  state: ItemState;
  refs: string[];
  room?: string | null;
  category?: string;
}

export interface SourceEvidence {
  text: string;
  kind?: 'event' | 'prose';
  timestamp?: string;
  section?: string;
  room?: string | null;
  guest?: string | null;
  type?: string;
  status?: string;
}

export interface HandoverResponse {
  morningDate: string;
  items: HandoverItem[];
  sources: Record<string, SourceEvidence>;
  warnings: string[];
  meta?: {
    hotelId: string;
    hotelName: string;
    timezone: string;
    shiftCutoff: string;
    eventsReceived: number;
    eventsInScope: number;
    eventsExcludedFuture: number;
    proseChunksInScope: number;
    proseChunksExcludedFuture: number;
    model?: string;
    requestId: string;
  };
}
