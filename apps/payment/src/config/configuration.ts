import { CurrencyCode } from '@app/common';

export interface PaymentConfig {
  env: string;
  port: number;
  corsOrigin: string | string[];
  database: {
    url: string;
  };
  rabbitmq: {
    url: string;
  };
  redis: {
    url: string;
  };
  // Shared with apps/auth so this service can independently verify JWTs
  // issued at login (signature + expiry only — no session-revocation
  // lookup, since payment has no sessions table; see JwtAuthGuard's doc
  // comment for the trade-off).
  jwt: {
    accessSecret: string;
  };
  // How this service reaches apps/auth for internal lookups (e.g. a
  // customer's email for transaction receipts).
  auth: {
    internalUrl: string;
    internalApiKey: string;
  };
  // Off until the customer/tier transfer caps are switched on (see
  // PayoutsService.assertWithinCaps); safe to deploy payment and auth in any order.
  transferCaps: {
    enforce: boolean;
  };
  payments: {
    // Raw config strings (e.g. 'vfd'), same lowercase convention as
    // SMS_PROVIDER/KYC_PROVIDER — mapped to PaymentProviderKey by
    // PaymentProviderRegistryService, not here.
    // Only bank-account currencies (NGN). Stablecoins don't go through the
    // provider registry; see `stablestack` below.
    providerByCurrency: Partial<Record<CurrencyCode, string>>;
  };
  // Customer-facing stablecoins on/off. Off = /crypto/* refuses, /wallets/me
  // and /features hide USDT/USDC. Provider webhooks keep working so in-flight
  // deposits/withdrawals still settle.
  stablecoin: {
    enabled: boolean;
  };
  // USDC/USDT wallets (apps/payment/src/crypto). Blank apiKey = crypto is off.
  stablestack: {
    baseUrl: string;
    apiKey: string;
    // The webhook endpoint's signing secret from the StableStack dashboard.
    webhookSecret: string;
    // Fiam's markup on StableStack's NGN rate, in percent ("1" = 1%). The
    // rate customers see is StableStack's rate less this.
    ngnMarkupPercent: string;
    // Fiam's VFD pool account: StableStack pays converted naira here and we
    // credit the customer's naira wallet. Blank accountNumber = convert is off.
    ngnPool: {
      accountNumber: string;
      bankCode: string;
      bankName: string;
      accountName: string;
    };
  };
  // One Slack incoming webhook per channel; blank = that feed is off.
  slack: {
    // Every credit/debit, successful or failed.
    paymentsWebhookUrl: string;
    // The hourly VFD pool vs customer-wallets report.
    poolBalanceWebhookUrl: string;
  };
  bills: {
    // Flat platform fee (naira) on every bill payment except airtime and
    // data. Decimal string; "0" disables it.
    serviceFee: string;
  };
  vfd: {
    authBaseUrl: string;
    walletBaseUrl: string;
    // Bills payment API lives on its own path under the same host and
    // shares the wallet API's AccessToken.
    billsBaseUrl: string;
    consumerKey: string;
    consumerSecret: string;
    webhookAuthToken: string;
    // VFD's own bank code — a toBank equal to this means an intra (VFD to
    // VFD) transfer rather than inter (VFD to another bank). Defaults to
    // the sandbox's own test value (see "5. Test Accounts" in VFD's docs).
    bankCode: string;
    // Prefixes every /transfer reference we generate — VFD requires
    // references to be "prefixed with wallet name e.g
    // TestWallet-AWW3WDIUWU4U".
    walletName: string;
  };
}

export default (): PaymentConfig => ({
  env: process.env.NODE_ENV ?? 'development',
  port: parseInt(process.env.PAYMENT_PORT ?? '7003', 10),
  corsOrigin: process.env.CORS_ORIGIN?.split(',') || '*',
  database: {
    url: process.env.PAYMENT_DATABASE_URL as string,
  },
  rabbitmq: {
    url: process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672',
  },
  redis: {
    url: process.env.REDIS_URL ?? 'redis://localhost:6379',
  },
  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET as string,
  },
  auth: {
    internalUrl: process.env.AUTH_INTERNAL_URL ?? 'http://localhost:7001',
    internalApiKey: process.env.INTERNAL_API_KEY ?? '',
  },
  transferCaps: {
    enforce: process.env.TRANSFER_CAPS_ENFORCED === 'true',
  },
  payments: {
    // Extensible: PAYMENT_PROVIDER_USD, PAYMENT_PROVIDER_GBP, etc. join this
    // map when those currencies launch — one env var + one entry.
    providerByCurrency: {
      [CurrencyCode.NGN]: process.env.PAYMENT_PROVIDER_NGN ?? 'vfd',
    },
  },
  stablecoin: {
    // Off unless explicitly 'true'.
    enabled: process.env.STABLECOIN_ENABLED?.trim().toLowerCase() === 'true',
  },
  stablestack: {
    baseUrl:
      process.env.STABLESTACK_BASE_URL?.trim() ||
      'https://api-staging.stablestack.com/api',
    apiKey: process.env.STABLESTACK_API_KEY ?? '',
    webhookSecret: process.env.STABLESTACK_WEBHOOK_SECRET ?? '',
    ngnMarkupPercent: process.env.CRYPTO_NGN_MARKUP_PERCENT?.trim() || '1',
    ngnPool: {
      accountNumber: process.env.CRYPTO_NGN_POOL_ACCOUNT_NUMBER?.trim() ?? '',
      bankCode: process.env.CRYPTO_NGN_POOL_BANK_CODE?.trim() ?? '',
      bankName: process.env.CRYPTO_NGN_POOL_BANK_NAME?.trim() ?? '',
      accountName: process.env.CRYPTO_NGN_POOL_ACCOUNT_NAME?.trim() ?? '',
    },
  },
  slack: {
    paymentsWebhookUrl: process.env.SLACK_WEBHOOK_PAYMENTS ?? '',
    poolBalanceWebhookUrl: process.env.SLACK_WEBHOOK_POOL_BALANCE ?? '',
  },
  bills: {
    serviceFee: process.env.BILLS_SERVICE_FEE?.trim() || '100',
  },
  vfd: {
    authBaseUrl:
      process.env.VFD_AUTH_BASE_URL ??
      'https://api-devapps.vfdbank.systems/vtech-wallet/api/v2/wallet2',
    walletBaseUrl:
      process.env.VFD_WALLET_BASE_URL ??
      'https://api-devapps.vfdbank.systems/vtech-wallet/api/v2/wallet2',
    billsBaseUrl:
      process.env.VFD_BILLS_BASE_URL ??
      'https://api-devapps.vfdbank.systems/vtech-bills/api/v2/billspaymentstore',
    consumerKey: process.env.VFD_CONSUMER_KEY ?? '',
    consumerSecret: process.env.VFD_CONSUMER_SECRET ?? '',
    webhookAuthToken: process.env.VFD_WEBHOOK_AUTH_TOKEN ?? '',
    bankCode: process.env.VFD_BANK_CODE ?? '999999',
    walletName: process.env.VFD_WALLET_NAME ?? 'ADL',
  },
});
