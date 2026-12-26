import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { requireEnv } from './config';
import { PaymentEvent } from './event';
import { StoredEvent } from './payment-state';

// raw_body is TEXT, not JSONB: it keeps exactly what was signed.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS payment_events (
    id          TEXT PRIMARY KEY,
    type        TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    payment_id  TEXT,
    amount      BIGINT,
    currency    TEXT,
    raw_body    TEXT NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS payment_events_payment_id ON payment_events (payment_id);
`;
const SCHEMA_LOCK = 727_001;

@Injectable()
export class EventsStore implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(EventsStore.name);
  private readonly pool = new Pool({
    connectionString: requireEnv('DATABASE_URL'),
    max: 5,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 10_000,
  });

  constructor() {
    // Without a listener, a dropped idle connection would crash the process.
    this.pool.on('error', (error) => this.logger.error(`Idle connection: ${error.message}`));
  }

  async onModuleInit(): Promise<void> {
    // Several instances can start at once, and IF NOT EXISTS alone can still race.
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_LOCK]);
      await client.query(SCHEMA);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }

  /** Returns false when an event with this id was already stored. */
  async add(event: PaymentEvent, rawBody: Buffer): Promise<boolean> {
    const result = await this.pool.query(
      `INSERT INTO payment_events (id, type, created_at, payment_id, amount, currency, raw_body)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO NOTHING`,
      [
        event.id,
        event.type,
        event.createdAt.toISOString(),
        event.paymentId,
        event.amount,
        event.currency,
        rawBody.toString('utf8'),
      ],
    );
    return result.rowCount === 1;
  }

  /** Events that describe the payment, oldest first at the provider. */
  async forPayment(paymentId: string): Promise<StoredEvent[]> {
    const { rows } = await this.pool.query(
      `SELECT type, amount, currency FROM payment_events
       WHERE payment_id = $1 AND amount IS NOT NULL
       ORDER BY created_at, id`,
      [paymentId],
    );
    // pg returns BIGINT as a string; amounts were checked to be safe integers.
    return rows.map((row) => ({ ...row, amount: Number(row.amount) }));
  }
}
