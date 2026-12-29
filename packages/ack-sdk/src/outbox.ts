import { DatabaseSync } from 'node:sqlite';

/**
 * Durable local outbound queue for the outbound-first Agent Connector
 * (ADR-0006, RF-012). Messages buffered while the platform is unreachable are
 * stored with their original Idempotency-Key so a process restart cannot lose
 * them and a replay after reconnect cannot create duplicates.
 */
export interface AckStoredOutbound {
  idempotencyKey: string;
  /** Relative API path captured at enqueue time (e.g. projects/<id>/conversations/<id>/messages). */
  path: string;
  /** JSON envelope body. */
  body: Record<string, unknown>;
  queuedAt: string;
}

export interface AckOutboundQueue {
  size(): number;
  enqueue(item: AckStoredOutbound): void;
  peek(): AckStoredOutbound | null;
  remove(idempotencyKey: string): void;
  close?(): void;
}

/** Bounded in-memory queue used when no durable store is configured. */
export class InMemoryOutboundQueue implements AckOutboundQueue {
  private readonly items: AckStoredOutbound[] = [];

  size(): number {
    return this.items.length;
  }

  enqueue(item: AckStoredOutbound): void {
    if (!this.items.some((existing) => existing.idempotencyKey === item.idempotencyKey)) {
      this.items.push(item);
    }
  }

  peek(): AckStoredOutbound | null {
    return this.items[0] ?? null;
  }

  remove(idempotencyKey: string): void {
    const index = this.items.findIndex((item) => item.idempotencyKey === idempotencyKey);
    if (index >= 0) this.items.splice(index, 1);
  }
}

interface OutboxRow {
  idempotency_key: string;
  path: string;
  body: string;
  queued_at: string;
}

/**
 * SQLite-backed durable outbound queue (Node.js built-in `node:sqlite`).
 * FIFO by insertion sequence; the idempotency key is unique so re-enqueueing
 * the same logical send is a no-op. Safe to reopen from a new process.
 */
export class SqliteOutboundQueue implements AckOutboundQueue {
  private readonly db: DatabaseSync;

  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ack_outbound_messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        idempotency_key TEXT NOT NULL UNIQUE,
        path TEXT NOT NULL,
        body TEXT NOT NULL,
        queued_at TEXT NOT NULL
      )
    `);
  }

  size(): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS count FROM ack_outbound_messages')
      .get() as unknown as { count: number } | undefined;
    return Number(row?.count ?? 0);
  }

  enqueue(item: AckStoredOutbound): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO ack_outbound_messages
           (idempotency_key, path, body, queued_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(item.idempotencyKey, item.path, JSON.stringify(item.body), item.queuedAt);
  }

  peek(): AckStoredOutbound | null {
    const row = this.db
      .prepare(
        `SELECT idempotency_key, path, body, queued_at
           FROM ack_outbound_messages
          ORDER BY seq ASC
          LIMIT 1`,
      )
      .get() as unknown as OutboxRow | undefined;
    if (!row) return null;
    return {
      idempotencyKey: row.idempotency_key,
      path: row.path,
      body: JSON.parse(row.body) as Record<string, unknown>,
      queuedAt: row.queued_at,
    };
  }

  remove(idempotencyKey: string): void {
    this.db
      .prepare('DELETE FROM ack_outbound_messages WHERE idempotency_key = ?')
      .run(idempotencyKey);
  }

  close(): void {
    this.db.close();
  }
}
