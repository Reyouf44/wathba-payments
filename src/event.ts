export interface PaymentEvent {
  id: string;
  type: string;
  createdAt: Date;
  /** Null only for event types this service does not know yet. */
  paymentId: string | null;
  amount: number | null;
  currency: string | null;
}

export const KNOWN_TYPES: readonly string[] = [
  'payment.created',
  'payment.paid',
  'payment.failed',
  'payment.refunded',
];

export class InvalidEventError extends Error {}

const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

/** Text PostgreSQL can store and an index can hold: no control characters, bounded length. */
export function isIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 255 &&
    value.trim() !== '' &&
    !/[\u0000-\u001f\u007f]/.test(value) &&
    value.isWellFormed()
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseTimestamp(value: unknown): Date {
  const match = typeof value === 'string' ? ISO_DATE_TIME.exec(value) : null;
  if (!match) throw new InvalidEventError('created_at must be an ISO 8601 date-time with a time zone');
  // Date.parse turns 30 February into 2 March, so check the day exists.
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(match[0]);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (Number.isNaN(date.getTime()) || year < 1970 || day > daysInMonth) {
    throw new InvalidEventError('created_at is not a real date');
  }
  return date;
}

export function parseEvent(rawBody: Buffer): PaymentEvent {
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody));
  } catch {
    throw new InvalidEventError('body is not valid JSON');
  }
  if (!isObject(body)) throw new InvalidEventError('body must be a JSON object');
  if (!isIdentifier(body.id)) throw new InvalidEventError('id must be a non-empty string');
  if (!isIdentifier(body.type)) throw new InvalidEventError('type must be a non-empty string');
  const createdAt = parseTimestamp(body.created_at);
  const base = { id: body.id, type: body.type, createdAt };
  const data = body.data;

  // The spec says "today one of": a new type is not an error, and answering 400
  // would make the provider retry it for ever. We know nothing about its data.
  if (!KNOWN_TYPES.includes(body.type)) {
    const paymentId = isObject(data) && isIdentifier(data.payment_id) ? data.payment_id : null;
    return { ...base, paymentId, amount: null, currency: null };
  }

  if (!isObject(data)) throw new InvalidEventError('data must be an object');
  if (!isIdentifier(data.payment_id)) {
    throw new InvalidEventError('data.payment_id must be a non-empty string');
  }
  if (!Number.isSafeInteger(data.amount) || (data.amount as number) <= 0) {
    throw new InvalidEventError('data.amount must be a positive whole number of halalas');
  }
  if (typeof data.currency !== 'string' || !/^[A-Z]{3}$/.test(data.currency)) {
    throw new InvalidEventError('data.currency must be a three-letter code');
  }
  return {
    ...base,
    paymentId: data.payment_id,
    amount: data.amount as number,
    currency: data.currency,
  };
}
