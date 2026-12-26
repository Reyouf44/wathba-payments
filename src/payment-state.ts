export type PaymentStatus = 'created' | 'paid' | 'failed' | 'partially_refunded' | 'refunded';

export interface PaymentState {
  payment_id: string;
  status: PaymentStatus;
  /** Null when only refunds have arrived so far: the full amount is not known yet. */
  amount: number | null;
  refunded_amount: number;
  currency: string;
}

export interface StoredEvent {
  type: string;
  amount: number;
  currency: string;
}

/**
 * Works out a payment's state from the set of its distinct events.
 *
 * Arrival order never matters, because this looks only at which events exist:
 *  - a refund proves the payment was paid, even if payment.paid is still on its way;
 *  - paid beats failed, because a payment that was paid never becomes failed.
 */
export function derivePaymentState(
  paymentId: string,
  events: readonly StoredEvent[],
): PaymentState | null {
  const find = (type: string) => events.find((event) => event.type === type);
  const created = find('payment.created');
  const paid = find('payment.paid');
  const failed = find('payment.failed');
  const refunds = events.filter((event) => event.type === 'payment.refunded');

  // What was actually paid is the best source for the amount.
  const source = paid ?? created ?? failed;
  const currency = (source ?? refunds[0])?.currency;
  if (currency === undefined) return null;

  const amount = source?.amount ?? null;
  const refunded = refunds.reduce((sum, refund) => sum + refund.amount, 0);

  let status: PaymentStatus;
  if (refunds.length > 0) {
    status = amount !== null && refunded >= amount ? 'refunded' : 'partially_refunded';
  } else if (paid) {
    status = 'paid';
  } else if (failed) {
    status = 'failed';
  } else {
    status = 'created';
  }
  return { payment_id: paymentId, status, amount, refunded_amount: refunded, currency };
}
