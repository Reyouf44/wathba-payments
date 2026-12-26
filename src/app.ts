import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { raw } from 'express';
import { EventsStore } from './events.store';
import { PaymentsController } from './payments.controller';

@Module({ controllers: [PaymentsController], providers: [EventsStore] })
export class AppModule {}

export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    abortOnError: false,
  });
  // The signature covers the exact bytes sent, so keep them, whatever the content type.
  app.use(raw({ type: () => true, limit: '1mb', inflate: false }));
  app.disable('x-powered-by');
  app.enableShutdownHooks();
  return app;
}
