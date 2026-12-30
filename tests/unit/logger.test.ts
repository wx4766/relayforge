import { describe, expect, it } from 'vitest';
import { runWithTraceContext } from '../../applications/relayforge-engineering/backend/src/common/trace-context';
import {
  createJsonLogger,
  type LogLevel,
} from '../../applications/relayforge-engineering/backend/src/observability/logger';

function capture() {
  const lines: { level: LogLevel; parsed: Record<string, unknown>; raw: string }[] = [];
  const logger = createJsonLogger({
    service: 'relayforge-test',
    write: (level, line) => {
      lines.push({ level, parsed: JSON.parse(line) as Record<string, unknown>, raw: line });
    },
  });
  return { logger, lines };
}

describe('structured JSON logger', () => {
  it('writes single-line JSON with service, level, context and message', () => {
    const { logger, lines } = capture();
    logger.log('hello world', 'MyContext');
    logger.warn('careful');
    logger.debug('detail', 'Ctx');
    logger.verbose('trace me', 'Ctx');
    logger.fatal('fatal error', 'Ctx');
    expect(lines.map((entry) => entry.level)).toEqual(['log', 'warn', 'debug', 'verbose', 'fatal']);
    expect(lines[0]?.parsed).toMatchObject({
      level: 'log',
      service: 'relayforge-test',
      context: 'MyContext',
      message: 'hello world',
    });
    expect(typeof lines[0]?.parsed.timestamp).toBe('string');
    expect(lines[1]?.parsed.context).toBeUndefined();
    expect(lines.map((entry) => entry.raw.includes('\n'))).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it('captures error stacks and non-string payloads safely', () => {
    const { logger, lines } = capture();
    logger.error('request failed', 'Error: boom\n    at handler', 'ExceptionsHandler');
    logger.error('wrapped error', new Error('bad input'));
    const circular: Record<string, unknown> = { ok: true };
    circular.self = circular;
    logger.log({ nested: 1 }, circular, 'Ctx');
    logger.log(42);

    expect(lines[0]?.parsed).toMatchObject({
      level: 'error',
      message: 'request failed',
      stack: 'Error: boom\n    at handler',
      context: 'ExceptionsHandler',
    });
    expect(lines[1]?.parsed).toMatchObject({
      level: 'error',
      message: 'wrapped error',
      stack: expect.stringContaining('bad input'),
    });
    expect(lines[2]?.parsed).toMatchObject({
      message: '{"nested":1}',
      context: 'Ctx',
    });
    expect((lines[2]?.parsed.params as unknown[])[0]).toBe('[unserializable]');
    expect(lines[3]?.parsed.message).toBe('42');
  });

  it('attaches traceId and requestId from the active trace context', () => {
    const { logger, lines } = capture();
    runWithTraceContext({ traceId: 'trace-log-1', requestId: 'req-log-1' }, () => {
      logger.log('inside request');
    });
    expect(lines[0]?.parsed).toMatchObject({
      traceId: 'trace-log-1',
      requestId: 'req-log-1',
    });
  });
});
