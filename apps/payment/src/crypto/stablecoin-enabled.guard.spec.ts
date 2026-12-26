import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentConfig } from '../config/configuration';
import { FeaturesController } from '../app.controller';
import { StablecoinEnabledGuard } from './stablecoin-enabled.guard';

const config = (enabled: boolean) =>
  ({ get: () => ({ enabled }) }) as unknown as ConfigService<
    PaymentConfig,
    true
  >;

describe('stablecoin switch', () => {
  it('refuses /crypto/* and tells the app it is off', () => {
    expect(() =>
      new StablecoinEnabledGuard(config(false)).canActivate(),
    ).toThrow(ForbiddenException);
    expect(new FeaturesController(config(false)).get()).toEqual({
      stablecoinEnabled: false,
    });
  });

  it('lets requests through and tells the app it is on', () => {
    expect(new StablecoinEnabledGuard(config(true)).canActivate()).toBe(true);
    expect(new FeaturesController(config(true)).get()).toEqual({
      stablecoinEnabled: true,
    });
  });
});
