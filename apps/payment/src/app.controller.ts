import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { DataSource } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { PaymentConfig } from './config/configuration';

// Placeholder shell — wallets/ledger/transactions/idempotency/outbox modules
// land in the step after auth, per the architecture plan.
@SkipThrottle()
@Controller('health')
export class AppController {
  constructor(private readonly dataSource: DataSource) {}

  // Liveness: the process is up. Used by the container healthcheck, so it
  // must not depend on anything external.
  @Get()
  check() {
    return { status: 'ok', service: 'payment' };
  }

  // Readiness: the dependencies this service cannot work without.
  @Get('ready')
  async ready() {
    try {
      await this.dataSource.query('SELECT 1');
    } catch {
      throw new ServiceUnavailableException({
        status: 'unavailable',
        db: 'down',
      });
    }
    return { status: 'ok', service: 'payment', db: 'up' };
  }
}

// What the app should show. Public: read before and after sign-in.
@SkipThrottle()
@Controller('features')
export class FeaturesController {
  constructor(private readonly config: ConfigService<PaymentConfig, true>) {}

  @Get()
  get() {
    return {
      stablecoinEnabled: this.config.get('stablecoin', { infer: true }).enabled,
    };
  }
}
