import { ROOT_CONTEXT, SeverityNumber, logs, trace, type Attributes } from '@opentelemetry/api';
import type { LoggerService } from '@nestjs/common';
import { currentSpanContext, currentTraceContext, currentTraceId } from '../common/trace-context';

export type LogLevel = 'log' | 'error' | 'warn' | 'debug' | 'verbose' | 'fatal';

const LEVEL_NUMBER: Record<LogLevel, { severity: SeverityNumber; text: string }> = {
  log: { severity: SeverityNumber.INFO, text: 'INFO' },
  error: { severity: SeverityNumber.ERROR, text: 'ERROR' },
  warn: { severity: SeverityNumber.WARN, text: 'WARN' },
  debug: { severity: SeverityNumber.DEBUG, text: 'DEBUG' },
  verbose: { severity: SeverityNumber.TRACE, text: 'TRACE' },
  fatal: { severity: SeverityNumber.FATAL, text: 'FATAL' },
};

export interface JsonLoggerOptions {
  service: string;
  /** Test hook: capture JSON lines without touching stdout/stderr. */
  write?: (level: LogLevel, line: string) => void;
}

function normalizeMessage(message: unknown): string {
  if (typeof message === 'string') return message;
  if (message instanceof Error) return message.message;
  try {
    return JSON.stringify(message) ?? String(message);
  } catch {
    return String(message);
  }
}

function safeExtra(value: unknown): unknown {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Error) return { name: value.name, message: value.message };
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return '[unserializable]';
  }
}

/**
 * Structured single-line JSON logger for production processes (Phase 4):
 * every line carries service/level/context, and log records emitted while an
 * API/worker trace context is active automatically carry traceId/requestId.
 * The same records are also forwarded to the OpenTelemetry Logs API (no-op
 * unless the SDK is started), enabling OTLP log export with trace linkage.
 */
export function createJsonLogger(options: JsonLoggerOptions): LoggerService {
  const { service } = options;
  const writeLine =
    options.write ??
    ((level: LogLevel, line: string) => {
      if (level === 'error' || level === 'fatal') process.stderr.write(`${line}\n`);
      else process.stdout.write(`${line}\n`);
    });

  const emit = (level: LogLevel, message: unknown, params: unknown[]): void => {
    const args = [...params];
    let context: string | undefined;
    let errorStack: string | undefined;
    if (level === 'error' && args.length >= 2) {
      errorStack = typeof args[0] === 'string' ? args[0] : undefined;
      if (typeof args[args.length - 1] === 'string') {
        context = args.pop() as string;
      }
      if (errorStack !== undefined) args.shift();
    } else if (args.length > 0 && typeof args[args.length - 1] === 'string') {
      context = args.pop() as string;
    }
    if (level === 'error' && errorStack === undefined && args[0] instanceof Error) {
      errorStack = args[0].stack ?? args[0].message;
      args.shift();
    }
    const text = normalizeMessage(message);
    const traceId = currentTraceId();
    const requestId = currentTraceContext()?.requestId;
    const entry: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level,
      service,
      ...(context ? { context } : {}),
      message: text,
      ...(traceId ? { traceId } : {}),
      ...(requestId ? { requestId } : {}),
      ...(errorStack ? { stack: errorStack } : {}),
      ...(args.length > 0 ? { params: args.map((arg) => safeExtra(arg)) } : {}),
    };
    writeLine(level, JSON.stringify(entry));

    try {
      const spanContext = currentSpanContext();
      const activeContext = spanContext
        ? trace.setSpanContext(ROOT_CONTEXT, { ...spanContext, isRemote: false })
        : ROOT_CONTEXT;
      const attributes: Attributes = {
        'log.level': level,
        'relayforge.service': service,
        ...(context ? { 'log.context': context } : {}),
        ...(traceId ? { 'relayforge.trace_id': traceId } : {}),
        ...(requestId ? { 'relayforge.request_id': requestId } : {}),
        ...(errorStack ? { 'exception.stacktrace': errorStack } : {}),
      };
      logs.getLogger('relayforge').emit({
        timestamp: new Date(),
        severityNumber: LEVEL_NUMBER[level].severity,
        severityText: LEVEL_NUMBER[level].text,
        body: text,
        attributes,
        context: activeContext,
      });
    } catch {
      // Logging must never break request or worker processing.
    }
  };

  return {
    log: (message: unknown, ...params: unknown[]) => emit('log', message, params),
    error: (message: unknown, ...params: unknown[]) => emit('error', message, params),
    warn: (message: unknown, ...params: unknown[]) => emit('warn', message, params),
    debug: (message: unknown, ...params: unknown[]) => emit('debug', message, params),
    verbose: (message: unknown, ...params: unknown[]) => emit('verbose', message, params),
    fatal: (message: unknown, ...params: unknown[]) => emit('fatal', message, params),
  };
}
