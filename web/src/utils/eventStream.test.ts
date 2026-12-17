import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createSseParser,
  parseSseText,
  RunUpdateStream,
  RUN_STREAM_RECONNECT_DELAYS_MS,
  SSE_MAX_BUFFER_LENGTH,
  type RunStreamStatus,
  type SseEvent
} from './eventStream';

interface ControlledResponse {
  response: Response;
  push(chunk: string): void;
  close(): void;
  fail(error: Error): void;
  isCancelled(): boolean;
}

interface ScheduledTask {
  callback: () => void;
  delayMs: number;
  cancelled: boolean;
}

function createControlledResponse(): ControlledResponse {
  let streamController!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
    },
    cancel() {
      cancelled = true;
    }
  });

  return {
    response: new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' }
    }),
    push(chunk) {
      streamController.enqueue(new TextEncoder().encode(chunk));
    },
    close() {
      streamController.close();
    },
    fail(error) {
      streamController.error(error);
    },
    isCancelled() {
      return cancelled;
    }
  };
}

function createScheduleHarness() {
  const tasks: ScheduledTask[] = [];
  const schedule = vi.fn((callback: () => void, delayMs: number) => {
    const task: ScheduledTask = { callback, delayMs, cancelled: false };
    tasks.push(task);
    return () => {
      task.cancelled = true;
    };
  });
  return { tasks, schedule };
}

async function flushAsync(turns = 8): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

async function flushEventLoop(): Promise<void> {
  await flushAsync();
  await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0));
  await flushAsync();
}

function captureUnhandledRejections() {
  const reasons: unknown[] = [];
  const handler = (reason: unknown) => {
    reasons.push(reason);
  };
  process.on('unhandledRejection', handler);
  return {
    reasons,
    stop: () => process.off('unhandledRejection', handler)
  };
}

afterEach(() => {
  delete window.AGENT_OFFICE_SESSION;
  vi.restoreAllMocks();
});

describe('SSE parser', () => {
  it('parses incremental chunks with LF/CRLF, ids, comments, and multi-line data', () => {
    const events: SseEvent[] = [];
    const parser = createSseParser((event) => events.push(event));

    parser.feed('id: 7\r\nevent: update\r');
    parser.feed('\ndata: {"runId":"r",\r');
    expect(events).toEqual([]);

    parser.feed('\ndata: "seq":2}\r\n: ping\r\nunique: ignored\r\n\r\n');
    expect(events).toEqual([
      {
        id: '7',
        event: 'update',
        data: '{"runId":"r",\n"seq":2}'
      }
    ]);

    parser.feed('data:first\ndata: second\nunknown: ignored\n\ndata: last\n\n');
    expect(events.slice(1)).toEqual([
      { event: 'message', data: 'first\nsecond' },
      { event: 'message', data: 'last' }
    ]);

    parser.feed('data: tail\n');
    parser.finish();
    expect(events).toHaveLength(3);
  });

  it('skips blocks without data and preserves malformed JSON as raw text', () => {
    const events = parseSseText(
      [
        ': ping',
        '',
        'event: ready',
        'id: 1',
        '',
        'event: update',
        'data: {not json',
        '',
        'event: update',
        'data:',
        'data: {"ok":true}',
        '',
        'data:',
        '',
        ''
      ].join('\n')
    );

    expect(events).toEqual([
      { event: 'update', data: '{not json' },
      { event: 'update', data: '\n{"ok":true}' },
      { event: 'message', data: '' }
    ]);
  });

  it('enforces the default 1MB limit and resynchronizes on a blank line', () => {
    const events: SseEvent[] = [];
    const parser = createSseParser((event) => events.push(event));

    parser.feed(`data: ${'x'.repeat(SSE_MAX_BUFFER_LENGTH)}\n\n`);
    expect(events).toEqual([]);

    parser.feed('data: recovered\n\n');
    expect(events).toEqual([{ event: 'message', data: 'recovered' }]);
  });

  it('drops oversized partial lines and events until the next blank line', () => {
    const events: SseEvent[] = [];
    const parser = createSseParser((event) => events.push(event), {
      maxBufferLength: 32
    });

    parser.feed('x'.repeat(33));
    parser.feed('tail\ndata: ignored\n\n');
    expect(events).toEqual([]);

    parser.feed(`data: ${'a'.repeat(20)}\n`);
    parser.feed(`data: ${'b'.repeat(20)}\n`);
    parser.feed('\n');
    expect(events).toEqual([]);

    parser.feed('event: update\ndata: ok\n\n');
    expect(events).toEqual([{ event: 'update', data: 'ok' }]);
  });
});

describe('RunUpdateStream', () => {
  it('uses the encoded URL, session headers, no-store, and coalesces updates per chunk', async () => {
    window.AGENT_OFFICE_SESSION = 'fake-session-token';
    const controlled = createControlledResponse();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(controlled.response);
    const { schedule, tasks } = createScheduleHarness();
    const onUpdate = vi.fn();
    const consoleSpies = [
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'log')
    ].map((spy) => spy.mockImplementation(() => undefined));
    const stream = new RunUpdateStream({
      runId: 'run/with space',
      onUpdate,
      bridgeUrl: () => 'http://bridge.test/base/',
      fetchImpl,
      schedule
    });

    stream.start();
    stream.start();
    await flushAsync();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://bridge.test/base/orchestration/runs/run%2Fwith%20space/stream');
    expect(String(url)).not.toContain('fake-session-token');
    expect(init?.method).toBe('GET');
    expect(init?.cache).toBe('no-store');
    expect(init?.body).toBeUndefined();
    expect(init?.headers).toMatchObject({
      'Content-Type': 'application/json',
      'X-Agent-Office-Session': 'fake-session-token'
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);

    controlled.push(
      [
        ': ping',
        '',
        'id: 1',
        'event: ready',
        'data: {"runId":"run/with space","seq":1}',
        '',
        ''
      ].join('\n')
    );
    await flushAsync();
    expect(onUpdate).not.toHaveBeenCalled();

    controlled.push(
      [
        'event: update',
        'data: {"runId":"run/with space","seq":2}',
        '',
        'event: update',
        'data: {"seq":3,"extra":true}',
        '',
        ''
      ].join('\n')
    );
    await flushAsync();
    expect(onUpdate).toHaveBeenCalledTimes(1);

    controlled.push('event: update\ndata: {not json\n\n');
    await flushAsync();
    expect(onUpdate).toHaveBeenCalledTimes(1);

    controlled.push('event: update\r\ndata: {"seq":4}\r\n\r\n');
    await flushAsync();
    expect(onUpdate).toHaveBeenCalledTimes(2);
    expect(tasks).toEqual([]);
    consoleSpies.forEach((spy) => expect(spy).not.toHaveBeenCalled());

    stream.stop();
    expect((init?.signal as AbortSignal).aborted).toBe(true);
  });

  it('supports relative bridge bases', async () => {
    const controlled = createControlledResponse();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(controlled.response);
    const { schedule } = createScheduleHarness();
    const stream = new RunUpdateStream({
      runId: 'run-relative',
      onUpdate: vi.fn(),
      bridgeUrl: () => '/bridge/',
      fetchImpl,
      schedule
    });

    stream.start();
    await flushAsync();

    expect(fetchImpl.mock.calls[0]?.[0]).toBe('/bridge/orchestration/runs/run-relative/stream');
    stream.stop();
  });

  it('retries with 1s-2s-4s-8s-10s backoff and resets after ready', async () => {
    const finalResponse = createControlledResponse();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => Promise.reject(new Error('offline')))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockImplementationOnce(() => Promise.reject(new Error('offline')))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementationOnce(() => Promise.reject(new Error('offline')))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(finalResponse.response);
    const { schedule, tasks } = createScheduleHarness();
    const onUpdate = vi.fn();
    const stream = new RunUpdateStream({
      runId: 'run-backoff',
      onUpdate,
      bridgeUrl: () => 'http://bridge.test',
      fetchImpl,
      schedule
    });

    stream.start();
    await flushAsync();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(tasks.map((task) => task.delayMs)).toEqual([1000]);

    for (let index = 0; index < 5; index += 1) {
      tasks[index]?.callback();
      await flushAsync();
    }
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(tasks.map((task) => task.delayMs)).toEqual([1000, 2000, 4000, 8000, 10000, 10000]);

    tasks[5]?.callback();
    await flushAsync();
    expect(fetchImpl).toHaveBeenCalledTimes(7);

    finalResponse.push('event: ready\ndata: {"seq":1}\n\n');
    finalResponse.push('event: end\ndata: {"reason":"timeout"}\n\n');
    await flushAsync();

    expect(finalResponse.isCancelled()).toBe(true);
    expect(tasks.map((task) => task.delayMs)).toEqual([1000, 2000, 4000, 8000, 10000, 10000, 1000]);
    expect(tasks.at(-1)?.delayMs).toBe(RUN_STREAM_RECONNECT_DELAYS_MS[0]);
    expect(onUpdate).not.toHaveBeenCalled();
    stream.stop();
  });

  it('resets backoff after an update and reconnects after a natural stream end', async () => {
    const thirdResponse = createControlledResponse();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => Promise.reject(new Error('offline')))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(thirdResponse.response);
    const { schedule, tasks } = createScheduleHarness();
    const onUpdate = vi.fn();
    const stream = new RunUpdateStream({
      runId: 'run-reset',
      onUpdate,
      bridgeUrl: () => 'http://bridge.test',
      fetchImpl,
      schedule
    });

    stream.start();
    await flushAsync();
    tasks[0]?.callback();
    await flushAsync();
    tasks[1]?.callback();
    await flushAsync();

    expect(tasks.map((task) => task.delayMs)).toEqual([1000, 2000]);
    thirdResponse.push('event: update\ndata: {"seq":3}\n\n');
    thirdResponse.close();
    await flushAsync();

    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(tasks.map((task) => task.delayMs)).toEqual([1000, 2000, 1000]);
    stream.stop();
  });

  it('silently retries 404, missing body, unsupported reader, and read errors', async () => {
    const unhandled = captureUnhandledRejections();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const unsupportedBodyResponse = {
      ok: true,
      body: { cancel: () => Promise.resolve() }
    } as unknown as Response;
    const brokenResponse = createControlledResponse();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('missing', { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(unsupportedBodyResponse)
      .mockResolvedValueOnce(brokenResponse.response);
    const { schedule, tasks } = createScheduleHarness();
    const stream = new RunUpdateStream({
      runId: 'run-errors',
      onUpdate: vi.fn(),
      bridgeUrl: () => 'http://bridge.test',
      fetchImpl,
      schedule
    });

    try {
      stream.start();
      await flushAsync();
      tasks[0]?.callback();
      await flushAsync();
      tasks[1]?.callback();
      await flushAsync();
      tasks[2]?.callback();
      await flushAsync();

      brokenResponse.fail(new Error('socket closed'));
      await flushEventLoop();

      expect(tasks.map((task) => task.delayMs)).toEqual([1000, 2000, 4000, 8000]);
      expect(unhandled.reasons).toEqual([]);
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      stream.stop();
      unhandled.stop();
    }
  });

  it('catches update callback failures and keeps the stream alive', async () => {
    const controlled = createControlledResponse();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(controlled.response);
    const { schedule, tasks } = createScheduleHarness();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onUpdate = vi.fn(() => {
      throw new Error('refresh failed');
    });
    const stream = new RunUpdateStream({
      runId: 'run-callback-error',
      onUpdate,
      bridgeUrl: () => 'http://bridge.test',
      fetchImpl,
      schedule
    });

    stream.start();
    await flushAsync();
    controlled.push('event: update\ndata: {"seq":1}\n\n');
    await flushAsync();
    controlled.push('event: update\ndata: {"seq":2}\n\n');
    await flushAsync();

    expect(onUpdate).toHaveBeenCalledTimes(2);
    expect(tasks).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
    stream.stop();
  });

  it('aborts a pending fetch on stop without reconnecting or reporting errors', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let capturedSignal: AbortSignal | undefined;
    const fetchImpl = vi.fn<typeof fetch>((_input, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        capturedSignal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true }
        );
      });
    });
    const { schedule, tasks } = createScheduleHarness();
    const onUpdate = vi.fn();
    const stream = new RunUpdateStream({
      runId: 'run-pending',
      onUpdate,
      bridgeUrl: () => 'http://bridge.test',
      fetchImpl,
      schedule
    });

    stream.start();
    await flushAsync();
    expect(capturedSignal?.aborted).toBe(false);

    stream.stop();
    expect(capturedSignal?.aborted).toBe(true);
    await flushEventLoop();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(tasks).toEqual([]);
    expect(onUpdate).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('cancels the reader and reconnect timer on stop, then can start again', async () => {
    const first = createControlledResponse();
    const second = createControlledResponse();
    const third = createControlledResponse();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(first.response)
      .mockResolvedValueOnce(second.response)
      .mockResolvedValueOnce(third.response);
    const { schedule, tasks } = createScheduleHarness();
    const onUpdate = vi.fn();
    const stream = new RunUpdateStream({
      runId: 'run-stop',
      onUpdate,
      bridgeUrl: () => 'http://bridge.test',
      fetchImpl,
      schedule
    });

    stream.start();
    stream.start();
    await flushAsync();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const firstSignal = fetchImpl.mock.calls[0]?.[1]?.signal as AbortSignal;
    expect(firstSignal.aborted).toBe(false);

    stream.stop();
    expect(firstSignal.aborted).toBe(true);
    await flushAsync();
    expect(first.isCancelled()).toBe(true);

    stream.start();
    stream.start();
    await flushAsync();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const secondSignal = fetchImpl.mock.calls[1]?.[1]?.signal as AbortSignal;
    expect(secondSignal.aborted).toBe(false);

    second.push('event: end\ndata: {"reason":"timeout"}\n\n');
    await flushAsync();
    expect(tasks).toHaveLength(1);
    const pendingReconnect = tasks[0];
    expect(pendingReconnect.delayMs).toBe(1000);
    expect(pendingReconnect.cancelled).toBe(false);

    stream.stop();
    expect(pendingReconnect.cancelled).toBe(true);
    pendingReconnect.callback();
    await flushAsync();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('cancels reconnect timers when the injected scheduler returns a raw handle', async () => {
    vi.useFakeTimers();
    try {
      const controlled = createControlledResponse();
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(controlled.response);
      const schedule = vi.fn((callback: () => void, delayMs: number) =>
        globalThis.setTimeout(callback, delayMs)
      );
      const stream = new RunUpdateStream({
        runId: 'run-raw-handle',
        onUpdate: vi.fn(),
        bridgeUrl: () => 'http://bridge.test',
        fetchImpl,
        schedule
      });

      stream.start();
      await flushAsync();
      controlled.push('event: end\ndata: {"reason":"timeout"}\n\n');
      await flushAsync();

      expect(vi.getTimerCount()).toBe(1);
      stream.stop();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(2000);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports honest connection status transitions for live indicators', async () => {
    const controlled = createControlledResponse();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(controlled.response);
    const { schedule } = createScheduleHarness();
    const statuses: RunStreamStatus[] = [];
    const stream = new RunUpdateStream({
      runId: 'run-status',
      onUpdate: vi.fn(),
      onStatus: (status) => statuses.push(status),
      bridgeUrl: () => 'http://bridge.test',
      fetchImpl,
      schedule
    });

    stream.start();
    stream.start();
    await flushAsync();
    expect(statuses).toEqual(['connecting']);

    controlled.push('event: ready\ndata: {"seq":1}\n\n');
    await flushAsync();
    expect(statuses).toEqual(['connecting', 'live']);

    controlled.push('event: update\ndata: {"seq":2}\n\n');
    await flushAsync();
    expect(statuses).toEqual(['connecting', 'live']);

    stream.stop();
    expect(statuses).toEqual(['connecting', 'live', 'stopped']);
  });

  it('reports reconnecting after a transport failure and tolerates observer errors', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const { schedule } = createScheduleHarness();
    const statuses: RunStreamStatus[] = [];
    const stream = new RunUpdateStream({
      runId: 'run-status-fail',
      onUpdate: vi.fn(),
      onStatus: (status) => {
        statuses.push(status);
        throw new Error('observer failed');
      },
      bridgeUrl: () => 'http://bridge.test',
      fetchImpl,
      schedule
    });

    stream.start();
    await flushAsync();
    expect(statuses).toEqual(['connecting', 'reconnecting']);
    stream.stop();
    expect(statuses).toEqual(['connecting', 'reconnecting', 'stopped']);
  });
});
