import { CanActivate, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentConfig } from '../config/configuration';

export const STABLECOIN_OFF = "Stablecoins aren't available right now.";

// Blocks the customer-facing /crypto/* endpoints while STABLECOIN_ENABLED is off.
@Injectable()
export class StablecoinEnabledGuard implements CanActivate {
  constructor(private readonly config: ConfigService<PaymentConfig, true>) {}

  canActivate(): boolean {
    if (!this.config.get('stablecoin', { infer: true }).enabled) {
      throw new ForbiddenException(STABLECOIN_OFF);
    }
    return true;
  }
}
