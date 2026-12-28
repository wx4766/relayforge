import { AsyncLocalStorage } from 'node:async_hooks';

export interface TraceContext {
  traceId: string;
  requestId: string;
}

const storage = new AsyncLocalStorage<TraceContext>();

/** Runs `fn` with the request trace/correlation context bound to async resources. */
export function runWithTraceContext<T>(context: TraceContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function currentTraceContext(): TraceContext | undefined {
  return storage.getStore();
}

export function currentTraceId(): string | undefined {
  return storage.getStore()?.traceId;
}
