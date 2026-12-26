import {
  BadRequestException,
  Controller,
  Get,
  Headers,
  HttpCode,
  Logger,
  NotFoundException,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { requireEnv } from './config';
import { InvalidEventError, isIdentifier, KNOWN_TYPES, parseEvent, PaymentEvent } from './event';
import { EventsStore } from './events.store';
import { derivePaymentState, PaymentState } from './payment-state';
import { signatureMatches } from './signature';

@Controller()
export class PaymentsController {
  private readonly logger = new Logger(PaymentsController.name);
  private readonly secret = requireEnv('WEBHOOK_SECRET');

  constructor(private readonly store: EventsStore) {}

  @Post('webhooks/payments')
  @HttpCode(200)
  async receive(
    @Req() request: Request,
    @Headers('x-signature') signature: unknown,
  ): Promise<{ received: true }> {
    const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    // Signature first: nothing in the body is trusted, or even parsed, before this.
    if (!signatureMatches(rawBody, signature, this.secret)) {
      throw new UnauthorizedException('signature does not match');
    }

    let event: PaymentEvent;
    try {
      event = parseEvent(rawBody);
    } catch (error) {
      if (error instanceof InvalidEventError) throw new BadRequestException(error.message);
      throw error;
    }

    // If this throws, the provider gets a 500 and sends the event again.
    const isNew = await this.store.add(event, rawBody);
    if (!isNew) this.logger.log(`Duplicate event ${event.id} ignored`);
    else if (!KNOWN_TYPES.includes(event.type)) {
      this.logger.warn(`Event ${event.id} has unknown type ${event.type}: stored, no effect`);
    }
    return { received: true };
  }

  @Get('payments/:paymentId')
  async read(@Param('paymentId') paymentId: string): Promise<PaymentState> {
    const state = isIdentifier(paymentId)
      ? derivePaymentState(paymentId, await this.store.forPayment(paymentId))
      : null;
    if (!state) throw new NotFoundException('payment not found');
    return state;
  }
}
