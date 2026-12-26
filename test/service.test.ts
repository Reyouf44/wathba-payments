import 'reflect-metadata';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { createApp } from '../src/app';
import { sign } from '../src/signature';

const SECRET = 'whsec_wathba_task';
const EXAMPLE =
  '{"id":"evt_0001","type":"payment.created","created_at":"2026-12-22T10:15:30.000Z","data":{"payment_id":"pay_1042","amount":15075,"currency":"SAR"}}';
const EXAMPLE_SIGNATURE = '0142d8b8810ca47918050fe4f98fcac7c5bf19ba7722431408350aa0f80f19c2';

let app: NestExpressApplication;
let db: Client;

beforeAll(async () => {
  process.env.WEBHOOK_SECRET = SECRET;
  app = await createApp();
  app.useLogger(false);
  await app.listen(0);
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
});
afterAll(async () => {
  await db?.end();
  await app?.close();
});

const post = (body: string | Buffer, signature = sign(Buffer.from(body), SECRET)) =>
  request(app.getHttpServer())
    .post('/webhooks/payments')
    .set('Content-Type', 'application/json')
    .set('X-Signature', signature)
    .send(body.toString());

const get = (id: string) => request(app.getHttpServer()).get(`/payments/${encodeURIComponent(id)}`);

function event(paymentId: string, kind: string, amount = 10_000, minute = 0) {
  return {
    id: `evt_${randomUUID()}`,
    type: `payment.${kind}`,
    created_at: `2026-12-22T10:${String(minute).padStart(2, '0')}:00.000Z`,
    data: { payment_id: paymentId, amount, currency: 'SAR' },
  };
}
const newPayment = () => `pay_${randomUUID()}`;
const send = (body: unknown) => post(JSON.stringify(body)).expect(200);

function permutations<T>(items: T[]): T[][] {
  if (items.length < 2) return [items];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

describe('signature', () => {
  it('accepts the example from the task', async () => {
    expect(EXAMPLE).toHaveLength(147);
    await post(EXAMPLE, EXAMPLE_SIGNATURE).expect(200);
    const { body } = await get('pay_1042').expect(200);
    expect(body).toEqual({
      payment_id: 'pay_1042', status: 'created', amount: 15075, refunded_amount: 0, currency: 'SAR',
    });
  });

  it('checks the raw bytes, not re-serialised JSON', async () => {
    const id = newPayment();
    const pretty = JSON.stringify(event(id, 'created'), null, 2) + '\n';
    await post(pretty).expect(200);
    await get(id).expect(200);
  });

  it('does not depend on the content type', async () => {
    const body = JSON.stringify(event(newPayment(), 'created'));
    await request(app.getHttpServer())
      .post('/webhooks/payments').set('Content-Type', 'text/plain')
      .set('X-Signature', sign(Buffer.from(body), SECRET)).send(body).expect(200);
  });

  it.each([
    ['wrong', '0'.repeat(64)],
    ['empty', ''],
    ['too short', 'abc'],
    ['uppercase', EXAMPLE_SIGNATURE.toUpperCase()],
  ])('answers 401 to a signature that is %s', (_name, signature) => post(EXAMPLE, signature).expect(401));

  it('answers 401 to a missing signature and stores nothing', async () => {
    const id = newPayment();
    await request(app.getHttpServer())
      .post('/webhooks/payments').send(event(id, 'created')).expect(401);
    await get(id).expect(404);
  });

  it('answers 401, not 400, to a bad body with a bad signature', () => post('{', '0'.repeat(64)).expect(401));
});

describe('validation', () => {
  const valid = event('pay_validation', 'created');
  const data = (change: object) => ({ ...valid, data: { ...valid.data, ...change } });
  it.each<[string, unknown]>([
    ['an array', []],
    ['null', null],
    ['no id', { ...valid, id: undefined }],
    ['numeric id', { ...valid, id: 7 }],
    ['id with a NUL', { ...valid, id: 'evt\u0000' }],
    ['no type', { ...valid, type: undefined }],
    ['no created_at', { ...valid, created_at: undefined }],
    ['created_at without a time zone', { ...valid, created_at: '2026-12-22T10:15:30' }],
    ['30 February', { ...valid, created_at: '2026-02-30T10:15:30Z' }],
    ['no data', { ...valid, data: undefined }],
    ['no payment_id', data({ payment_id: undefined })],
    ['fractional amount', data({ amount: 150.75 })],
    ['text amount', data({ amount: '15075' })],
    ['negative amount', data({ amount: -1 })],
    ['zero amount', data({ amount: 0 })],
    ['amount too large to be exact', data({ amount: 2 ** 53 })],
    ['bad currency', data({ currency: 'riyal' })],
  ])('answers 400 to %s', (_name, body) => post(JSON.stringify(body)).expect(400));

  it.each(['', '{', 'hello'])('answers 400 to signed non-JSON %j', (body) => post(body).expect(400));

  it('accepts a time with an offset', () => send({ ...valid, created_at: '2026-12-22T13:15:30+03:00' }));
});

describe('payment state', () => {
  const run = async (events: unknown[], id: string) => {
    for (const e of events) await send(e);
    return (await get(id).expect(200)).body;
  };

  it.each([
    ['created', ['created'], 'created', 0],
    ['paid', ['created', 'paid'], 'paid', 0],
    ['failed', ['created', 'failed'], 'failed', 0],
    ['paid on a second try', ['created', 'failed', 'paid'], 'paid', 0],
  ])('%s', async (_name, kinds, status, refunded) => {
    const id = newPayment();
    const state = await run(kinds.map((kind, i) => event(id, kind, 10_000, i)), id);
    expect(state).toEqual({
      payment_id: id, status, amount: 10_000, refunded_amount: refunded, currency: 'SAR',
    });
  });

  it('is the same for every arrival order, with every event sent twice', async () => {
    // 4 events, 24 orders. The two refunds are equal on purpose: they are not duplicates.
    await Promise.all(
      permutations([0, 1, 2, 3]).map(async (order) => {
        const id = newPayment();
        const events = [
          event(id, 'created', 10_000, 0), event(id, 'paid', 10_000, 1),
          event(id, 'refunded', 5_000, 2), event(id, 'refunded', 5_000, 3),
        ];
        const state = await run(order.flatMap((i) => [events[i], events[i]]), id);
        expect(state).toMatchObject({ status: 'refunded', amount: 10_000, refunded_amount: 10_000 });
      }),
    );
  });

  it('goes through partially_refunded', async () => {
    const id = newPayment();
    const first = [event(id, 'created'), event(id, 'paid'), event(id, 'refunded', 4_000)];
    expect(await run(first, id)).toMatchObject({ status: 'partially_refunded', refunded_amount: 4_000 });
    expect(await run([event(id, 'refunded', 6_000)], id)).toMatchObject({ status: 'refunded', refunded_amount: 10_000 });
  });

  it('counts a refund that arrives before payment.paid', async () => {
    const id = newPayment();
    expect(await run([event(id, 'created'), event(id, 'refunded', 4_000, 5)], id)).toMatchObject({
      status: 'partially_refunded', amount: 10_000, refunded_amount: 4_000,
    });
  });

  it('says the amount is unknown when only a refund has arrived', async () => {
    const id = newPayment();
    expect(await run([event(id, 'refunded', 4_000)], id)).toMatchObject({
      status: 'partially_refunded', amount: null, refunded_amount: 4_000,
    });
  });

  it('counts simultaneous copies once and simultaneous refunds all', async () => {
    const id = newPayment();
    await send(event(id, 'paid', 10_000));
    const refunds = Array.from({ length: 10 }, () => event(id, 'refunded', 500));
    await Promise.all(refunds.flatMap((r) => [send(r), send(r), send(r)]));
    expect((await get(id)).body).toMatchObject({ status: 'partially_refunded', refunded_amount: 5_000 });
  });

  it('accepts and keeps an unknown event type without changing the payment', async () => {
    const id = newPayment();
    const unknown = { ...event(id, 'disputed'), data: { payment_id: id, reason: 'fraud' } };
    expect(await run([event(id, 'paid'), unknown], id)).toMatchObject({ status: 'paid' });
    const { rows } = await db.query('SELECT raw_body FROM payment_events WHERE id = $1', [unknown.id]);
    expect(rows).toEqual([{ raw_body: JSON.stringify(unknown) }]);
  });

  it.each(['pay_never_seen', 'a\u0000b'])('answers 404 to unknown payment %j', (id) => get(id).expect(404));
});

describe('failure and restart', () => {
  it('answers 500 when the event cannot be stored, and takes it on the retry', async () => {
    const id = newPayment();
    const body = JSON.stringify(event(id, 'created'));
    await db.query('ALTER TABLE payment_events RENAME TO payment_events_away');
    try {
      await post(body).expect(500);
    } finally {
      await db.query('ALTER TABLE payment_events_away RENAME TO payment_events');
    }
    await post(body).expect(200);
    await get(id).expect(200);
  });

  it('lets several instances start together and share the state', async () => {
    const id = newPayment();
    await send(event(id, 'paid'));
    const others = await Promise.all([createApp(), createApp(), createApp()]);
    try {
      await Promise.all(others.map((other) => other.init()));
      for (const other of others) {
        const { body } = await request(other.getHttpServer()).get(`/payments/${id}`).expect(200);
        expect(body.status).toBe('paid');
      }
    } finally {
      await Promise.all(others.map((other) => other.close()));
    }
  });
});
