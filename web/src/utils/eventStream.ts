import { bridgeBase, sessionHeaders } from '../api/client';

export const SSE_MAX_BUFFER_LENGTH = 1024 * 1024;
export const RUN_STREAM_RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 10000] as const;
export const DEFAULT_SSE_EVENT = 'message';

export interface SseEvent {
  event: string;
  data: string;
  id?: string;
}

export interface SseParserOptions {
  maxBufferLength?: number;
}

export interface SseParser {
  feed(chunk: string): void;
  finish(): void;
}

export type RunStreamStatus = 'stopped' | 'connecting' | 'live' | 'reconnecting';

export interface RunUpdateStreamOptions {
  runId: string;
  onUpdate: () => void;
  onStatus?: (status: RunStreamStatus) => void;
  bridgeUrl?: () => string;
  fetchImpl?: typeof fetch;
  schedule?: (callback: () => void, delayMs: number) => unknown;
}

/**
 * Incremental SSE parser. Events are dispatched only when a blank line completes them.
 * Unterminated lines or events remaining at finish() are discarded.
 */
export function createSseParser(
  onEvent: (event: SseEvent) => void,
  options: SseParserOptions = {}
): SseParser {
  const maxBufferLength = Math.max(1, Math.floor(options.maxBufferLength ?? SSE_MAX_BUFFER_LENGTH));
  let buffer = '';
  let eventName = '';
  let eventId: string | undefined;
  let dataLines: string[] = [];
  let dataLength = 0;
  let discardingLine = false;
  let discardingEvent = false;

  function clearEvent(): void {
    eventName = '';
    eventId = undefined;
    dataLines = [];
    dataLength = 0;
  }

  function dispatchEvent(): void {
    const hasData = dataLines.length > 0;
    const data = dataLines.join('\n');
    const event = eventName || DEFAULT_SSE_EVENT;
    const id = eventId;
    clearEvent();
    if (!hasData) return;
    onEvent(id === undefined ? { event, data } : { event, data, id });
  }

  function appendData(value: string): void {
    const nextLength = dataLength + value.length + (dataLines.length > 0 ? 1 : 0);
    if (nextLength > maxBufferLength) {
      clearEvent();
      discardingEvent = true;
      return;
    }
    dataLines.push(value);
    dataLength = nextLength;
  }

  function processLine(line: string): void {
    if (discardingEvent) {
      if (line === '') {
        discardingEvent = false;
        clearEvent();
      }
      return;
    }

    if (line.length > maxBufferLength) {
      clearEvent();
      discardingEvent = true;
      return;
    }

    if (line === '') {
      dispatchEvent();
      return;
    }
    if (line.startsWith(':')) return;

    const colonIndex = line.indexOf(':');
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? '' : line.slice(colonIndex + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') {
      eventName = value;
    } else if (field === 'data') {
      appendData(value);
    } else if (field === 'id') {
      eventId = value.includes('\0') ? undefined : value;
    }
  }

  function feed(chunk: string): void {
    if (!chunk) return;

    if (discardingLine) {
      const newlineIndex = chunk.indexOf('\n');
      if (newlineIndex === -1) return;
      discardingLine = false;
      chunk = chunk.slice(newlineIndex + 1);
      if (!chunk) return;
    }

    buffer += chunk;
    let cursor = 0;
    while (cursor < buffer.length) {
      const newlineIndex = buffer.indexOf('\n', cursor);
      if (newlineIndex === -1) break;
      let line = buffer.slice(cursor, newlineIndex);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      cursor = newlineIndex + 1;
      processLine(line);
    }
    buffer = buffer.slice(cursor);

    if (buffer.length > maxBufferLength) {
      buffer = '';
      clearEvent();
      discardingEvent = true;
      discardingLine = true;
    }
  }

  function finish(): void {
    buffer = '';
    clearEvent();
    discardingLine = false;
    discardingEvent = false;
  }

  return { feed, finish };
}

export function parseSseText(text: string, options: SseParserOptions = {}): SseEvent[] {
  const events: SseEvent[] = [];
  const parser = createSseParser((event) => events.push(event), options);
  parser.feed(text);
  parser.finish();
  return events;
}

function isValidJson(data: string): boolean {
  try {
    JSON.parse(data);
    return true;
  } catch {
    return false;
  }
}

function defaultSchedule(callback: () => void, delayMs: number): unknown {
  return globalThis.setTimeout(callback, delayMs);
}

/**
 * Resumable run update stream backed by authenticated fetch + SSE reads.
 * It never reports errors visibly; polling remains the caller's fallback.
 */
export class RunUpdateStream {
  private readonly runId: string;
  private readonly onUpdate: () => void;
  private readonly onStatus?: (status: RunStreamStatus) => void;
  private readonly bridgeUrl: () => string;
  private readonly fetchImpl: typeof fetch;
  private readonly schedule: (callback: () => void, delayMs: number) => unknown;
  private active = false;
  private generation = 0;
  private retryAttempt = 0;
  private status: RunStreamStatus = 'stopped';
  private controller: AbortController | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private cancelReconnect: (() => void) | null = null;

  constructor(options: RunUpdateStreamOptions) {
    this.runId = options.runId;
    this.onUpdate = options.onUpdate;
    this.onStatus = options.onStatus;
    this.bridgeUrl = options.bridgeUrl ?? bridgeBase;
    this.fetchImpl =
      options.fetchImpl ??
      ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
    this.schedule = options.schedule ?? defaultSchedule;
  }

  private setStatus(next: RunStreamStatus): void {
    if (this.status === next) return;
    this.status = next;
    try {
      this.onStatus?.(next);
    } catch {
      // Status observers must never break the stream or polling fallback.
    }
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.generation += 1;
    this.retryAttempt = 0;
    this.clearReconnect();
    this.setStatus('connecting');
    void this.connect(this.generation);
  }

  stop(): void {
    this.active = false;
    this.generation += 1;
    this.clearReconnect();

    const controller = this.controller;
    this.controller = null;
    try {
      controller?.abort();
    } catch {
      // Abort must remain best effort during teardown.
    }

    const reader = this.reader;
    this.reader = null;
    if (reader) this.cancelReader(reader);
    this.setStatus('stopped');
  }

  private isCurrent(generation: number): boolean {
    return this.active && this.generation === generation;
  }

  private buildUrl(): string {
    const base = String(this.bridgeUrl() || '').replace(/\/+$/, '');
    return `${base}/orchestration/runs/${encodeURIComponent(this.runId)}/stream`;
  }

  private clearReconnect(): void {
    const cancel = this.cancelReconnect;
    this.cancelReconnect = null;
    if (!cancel) return;
    try {
      cancel();
    } catch {
      // Timer cancellation must remain best effort during teardown.
    }
  }

  private scheduleReconnect(generation: number, markReconnecting = true): void {
    if (!this.isCurrent(generation) || this.cancelReconnect) return;
    if (markReconnecting) this.setStatus('reconnecting');

    const delayIndex = Math.min(this.retryAttempt, RUN_STREAM_RECONNECT_DELAYS_MS.length - 1);
    const delayMs = RUN_STREAM_RECONNECT_DELAYS_MS[delayIndex];
    this.retryAttempt = Math.min(this.retryAttempt + 1, RUN_STREAM_RECONNECT_DELAYS_MS.length - 1);

    let cancelFn: () => void = () => undefined;
    let callbackRan = false;
    let tokenActive = false;
    try {
      const scheduled = this.schedule(() => {
        callbackRan = true;
        if (tokenActive && this.cancelReconnect !== cancelFn) return;
        if (this.cancelReconnect === cancelFn) this.cancelReconnect = null;
        if (!this.isCurrent(generation)) return;
        void this.connect(generation);
      }, delayMs);
      cancelFn =
        typeof scheduled === 'function'
          ? (scheduled as () => void)
          : () => {
              try {
                globalThis.clearTimeout(scheduled as ReturnType<typeof globalThis.setTimeout>);
              } catch {
                // Handle cancellation is best effort for injected schedulers.
              }
            };
      if (!callbackRan) {
        tokenActive = true;
        this.cancelReconnect = cancelFn;
      }
    } catch {
      this.cancelReconnect = null;
    }
  }

  private cancelReader(reader: ReadableStreamDefaultReader<Uint8Array>): void {
    try {
      void reader.cancel().catch(() => undefined);
    } catch {
      // Reader may already be closed or released.
    }
  }

  private cancelResponse(response: Response): void {
    const body = response.body;
    if (!body) return;
    try {
      void body.cancel().catch(() => undefined);
    } catch {
      // Body may already be locked or closed.
    }
  }

  private async connect(generation: number): Promise<void> {
    if (!this.isCurrent(generation)) return;

    const controller = new AbortController();
    this.controller = controller;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let reconnect = false;
    let markReconnecting = true;

    try {
      const response = await this.fetchImpl(this.buildUrl(), {
        method: 'GET',
        headers: sessionHeaders(),
        cache: 'no-store',
        signal: controller.signal
      });

      if (!this.isCurrent(generation)) {
        this.cancelResponse(response);
        return;
      }
      if (!response.ok || !response.body || typeof response.body.getReader !== 'function') {
        this.cancelResponse(response);
        reconnect = true;
        return;
      }

      reader = response.body.getReader();
      this.reader = reader;
      const decoder = new TextDecoder();
      let pendingUpdate = false;
      let ended = false;

      const parser = createSseParser((event) => {
        if (!this.isCurrent(generation) || ended) return;
        if (event.event === 'ready') {
          if (!isValidJson(event.data)) return;
          this.retryAttempt = 0;
          this.setStatus('live');
          return;
        }
        if (event.event === 'update') {
          if (!isValidJson(event.data)) return;
          this.retryAttempt = 0;
          this.setStatus('live');
          pendingUpdate = true;
          return;
        }
        if (event.event === 'end') {
          ended = true;
        }
      });

      const flushUpdate = (): void => {
        if (!pendingUpdate) return;
        pendingUpdate = false;
        if (!this.isCurrent(generation)) return;
        try {
          this.onUpdate();
        } catch {
          // Callback failures must not break the stream or polling fallback.
        }
      };

      while (this.isCurrent(generation)) {
        const result = await reader.read();
        if (!this.isCurrent(generation)) return;

        if (result.done) {
          const tail = decoder.decode();
          if (tail) parser.feed(tail);
          parser.finish();
          flushUpdate();
          reconnect = this.isCurrent(generation);
          markReconnecting = false;
          break;
        }

        const text = decoder.decode(result.value, { stream: true });
        if (text) parser.feed(text);
        flushUpdate();

        if (ended) {
          parser.finish();
          reconnect = this.isCurrent(generation);
          markReconnecting = false;
          break;
        }
      }

      if (ended) this.cancelReader(reader);
    } catch {
      if (this.isCurrent(generation) && !controller.signal.aborted) reconnect = true;
    } finally {
      if (reader) {
        if (this.reader === reader) this.reader = null;
        try {
          reader.releaseLock();
        } catch {
          // A stopped reader may still have an outstanding read request.
        }
      }
      if (this.controller === controller) this.controller = null;
      if (reconnect && this.isCurrent(generation)) {
        this.scheduleReconnect(generation, markReconnecting);
      }
    }
  }
}
