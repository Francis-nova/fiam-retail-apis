import { Module } from '@nestjs/common';
import { RateLimitModule, AppLoggerModule } from '@app/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { FeaturesController, AppController } from './app.controller';
import configuration, { PaymentConfig } from './config/configuration';
import { validate } from './config/env.validation';
import { DatabaseModule } from './database/database.module';
import { WalletsModule } from './wallets/wallets.module';
import { MessagingModule } from './messaging/messaging.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { TransactionsModule } from './transactions/transactions.module';
import { BanksModule } from './banks/banks.module';
import { BeneficiariesModule } from './beneficiaries/beneficiaries.module';
import { PayoutsModule } from './payouts/payouts.module';
import { BillsModule } from './bills/bills.module';
import { TreasuryModule } from './treasury/treasury.module';
import { InternalModule } from './internal/internal.module';
import { CryptoModule } from './crypto/crypto.module';

@Module({
  imports: [
    AppLoggerModule.forRoot('payment'),
    RateLimitModule.forRoot('payment'),
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: 'apps/payment/.env',
      load: [configuration],
      validate,
    }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService<PaymentConfig, true>) => {
        const redisUrl = configService.get<string>('redis.url', {
          infer: true,
        });
        return { connection: { url: redisUrl } };
      },
    }),
    DatabaseModule,
    WalletsModule,
    MessagingModule,
    WebhooksModule,
    TransactionsModule,
    BanksModule,
    BeneficiariesModule,
    PayoutsModule,
    BillsModule,
    TreasuryModule,
    InternalModule,
    CryptoModule,
  ],
  controllers: [AppController, FeaturesController],
})
export class AppModule {}
