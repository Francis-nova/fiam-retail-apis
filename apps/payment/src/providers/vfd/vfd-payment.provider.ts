import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { providerFetch, sha512, safeJson, sanitizeText } from '@app/common';
import { PaymentConfig } from '../../config/configuration';
import { PaymentProviderKey } from '../../wallets/entities/address.entity';
import {
  PaymentProvider,
  ProviderAccount,
  ProviderAccountApplicant,
  ProviderAccountDetails,
  ProviderBank,
  ProviderInitiateTransferInput,
  ProviderTransferRecipient,
  ProviderTransferRecipientInput,
  ProviderTransferResult,
  ProviderTransferType,
} from '../payment-provider.interface';
import {
  BillsProvider,
  ProviderBillItem,
  ProviderBillPayInput,
  ProviderCustomerValidation,
  ProviderBillResult,
  ProviderBiller,
} from '../bills-provider.interface';
import { extractBillDetails, extractBillTokens } from './vfd-bill-token';
import { extractCustomerInfo } from './vfd-customer-info';
import { formatDateForVfd } from './vfd-date.util';
import { normalizeVfdBankList } from './vfd-bank-list.util';
import {
  classifyVfdTransferResponse,
  classifyVfdTransactionStatus,
  resolveVfdOutcome,
} from './vfd-transfer-codes';
import {
  VfdAccountEnquiryResponse,
  VfdBillCategoryResponse,
  VfdBillerItemsResponse,
  VfdBillerListResponse,
  VfdBillPayResponse,
  VfdBillStatusResponse,
  VfdBankListResponse,
  VfdCreateAccountResponse,
  VfdRecipientResponse,
  VfdTokenResponse,
  VfdTransactionStatusResponse,
  VfdTransferResponse,
} from './vfd.types';

function maskTail(value: string): string {
  return value.length <= 4
    ? '****'
    : `${'*'.repeat(value.length - 4)}${value.slice(-4)}`;
}

const TOKEN_TTL_SECONDS = 3600;

// VFD wallets API — https://vbaas-docs.vfdtech.ng/
// Auth is a 1-hour token (validityTime is in minutes), cached in memory and
// refreshed shortly before it expires — same shape as QoreIdBvnProvider's
// token cache in apps/auth, but we still track expiresAt defensively and
// clear+retry once on a rejected token.
@Injectable()
export class VfdPaymentProvider implements PaymentProvider, BillsProvider {
  readonly key = PaymentProviderKey.VFD;

  private readonly logger = new Logger(VfdPaymentProvider.name);
  private cachedToken: { accessToken: string; expiresAt: number } | null = null;
  // In-flight token request, shared by concurrent callers. VFD only honours
  // the most recently issued token, so parallel calls each fetching their
  // own would invalidate one another (403 "Invalid wallet token").
  private tokenRequest: Promise<string> | null = null;

  constructor(
    private readonly configService: ConfigService<PaymentConfig, true>,
  ) {}

  private fetchAccessToken(): Promise<string> {
    this.tokenRequest ??= this.requestAccessToken().finally(() => {
      this.tokenRequest = null;
    });
    return this.tokenRequest;
  }

  private async requestAccessToken(): Promise<string> {
    const { authBaseUrl, consumerKey, consumerSecret } = this.configService.get(
      'vfd',
      { infer: true },
    );
    if (!consumerKey || !consumerSecret) {
      throw new ServiceUnavailableException(
        'Payments are temporarily unavailable. Please try again shortly.',
      );
    }

    const response = await providerFetch('VFD', `${authBaseUrl}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        consumerKey,
        consumerSecret,
        validityTime: String(TOKEN_TTL_SECONDS / 60),
      }),
    });
    const body = (await response
      .json()
      .catch(() => null)) as VfdTokenResponse | null;

    if (!response.ok || body?.status !== '00' || !body.data?.access_token) {
      this.logger.error(
        `VFD token request failed: ${response.status} ${safeJson(body)}`,
      );
      throw new ServiceUnavailableException(
        'Payments are temporarily unavailable. Please try again shortly.',
      );
    }

    // Never cache past the hour we asked for, even if VFD reports longer.
    const ttlSeconds = Math.min(
      body.data.expires_in ?? TOKEN_TTL_SECONDS,
      TOKEN_TTL_SECONDS,
    );
    this.cachedToken = {
      accessToken: body.data.access_token,
      expiresAt: Date.now() + ttlSeconds * 1000,
    };
    return this.cachedToken.accessToken;
  }

  private async getAccessToken(): Promise<string> {
    if (this.cachedToken && this.cachedToken.expiresAt > Date.now() + 30_000) {
      return this.cachedToken.accessToken;
    }
    return this.fetchAccessToken();
  }

  // VFD reports a rejected/replaced token as `403 {"message":"Invalid wallet
  // token"}` rather than a 401 — same remedy: fetch a fresh one and retry.
  private async isInvalidWalletToken(response: Response): Promise<boolean> {
    if (response.status !== 403) return false;
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as { message?: string } | null;
    return /invalid wallet token/i.test(body?.message ?? '');
  }

  // Shared by every VFD call site: attaches the cached token, retries once
  // with a fresh token on a 401 (cached token was rejected). Centralizing
  // this is what lets createAccount/listBanks/getAccountDetails/
  // lookupTransferRecipient/initiateTransfer/queryTransferStatus all avoid
  // repeating the same retry dance.
  private async authorizedFetch(
    url: string,
    init: RequestInit = {},
  ): Promise<Response> {
    let accessToken = await this.getAccessToken();
    const withToken = (token: string): RequestInit => ({
      ...init,
      headers: { ...(init.headers ?? {}), AccessToken: token },
    });
    let response = await providerFetch('VFD', url, withToken(accessToken));
    if (
      response.status === 401 ||
      (await this.isInvalidWalletToken(response))
    ) {
      // Only discard the cache if the rejected token is still the current
      // one — a concurrent call may already have refreshed it, and fetching
      // yet another token would invalidate that fresh one.
      if (this.cachedToken?.accessToken === accessToken) {
        this.cachedToken = null;
      }
      accessToken = await this.getAccessToken();
      response = await providerFetch('VFD', url, withToken(accessToken));
    }
    return response;
  }

  async createAccount(
    applicant: ProviderAccountApplicant,
  ): Promise<ProviderAccount> {
    const { walletBaseUrl } = this.configService.get('vfd', { infer: true });

    // Only the tiers endpoint takes a NIN, and with it VFD wants the date as
    // YYYY-MM-DD (our own format); with a BVN it wants DD-Mon-YYYY.
    const [path, query] =
      'nin' in applicant
        ? [
            '/client/tiers/individual',
            { nin: applicant.nin, dateOfBirth: applicant.dateOfBirth },
          ]
        : [
            '/client/create',
            {
              bvn: applicant.bvn,
              dateOfBirth: formatDateForVfd(applicant.dateOfBirth),
            },
          ];

    const response = await this.authorizedFetch(
      `${walletBaseUrl}${path}?${new URLSearchParams(query).toString()}`,
      { method: 'POST' },
    );

    const body = (await response
      .json()
      .catch(() => null)) as VfdCreateAccountResponse | null;

    if (!body) {
      this.logger.error(
        `VFD account creation returned no parseable body: ${response.status}`,
      );
      throw new ServiceUnavailableException(
        'Account creation is currently unavailable. Please try again shortly.',
      );
    }

    // "01" — Client Account Exists — is a success path, not an error: it's
    // what makes RabbitMQ redelivery idempotent even before our own DB
    // constraints kick in.
    if (body.status === '00' || body.status === '01') {
      const accountNumber = body.data?.accountNo;
      if (!accountNumber) {
        this.logger.error(
          `VFD account creation "${body.status}" had no accountNo: ${safeJson(body)}`,
        );
        throw new ServiceUnavailableException(
          'Account creation is currently unavailable. Please try again shortly.',
        );
      }
      const name = [
        body.data?.firstname,
        body.data?.middlename,
        body.data?.lastname,
      ]
        .filter(Boolean)
        .join(' ');
      return {
        provider: this.key,
        accountNumber,
        accountName: name || null,
        providerTierRaw: body.data?.currentTier ?? null,
        metadata: body.data ?? {},
      };
    }

    // Validation / applicant-data errors — the customer's BVN/NIN/DOB didn't
    // check out with VFD, this isn't a provider-availability problem.
    if (['102', '103', '106', '199', '929'].includes(body.status ?? '')) {
      this.logger.warn(
        // VFD echoes the rejected number back ("Invalid nin: ...").
        `VFD account creation rejected: ${body.status} ${sanitizeText(body.message ?? '')}`,
      );
      throw new BadRequestException(
        'We could not create your account with the details provided. Please check them and try again.',
      );
    }

    // "119" (Not Authorized to Create Clients) means our own credentials/
    // permissions are misconfigured on VFD's side, not a bad customer
    // input — surface it as our own unavailability, not their fault.
    this.logger.error(
      `VFD account creation failed: ${response.status} ${safeJson(body)}`,
    );
    throw new ServiceUnavailableException(
      'Account creation is currently unavailable. Please try again shortly.',
    );
  }

  // 999999 = VFD's own bank code, so a destination with that code is a
  // VFD-to-VFD (intra) transfer; anything else is inter-bank.
  resolveTransferType(bankCode: string): ProviderTransferType {
    const { bankCode: ownBankCode } = this.configService.get('vfd', {
      infer: true,
    });
    return bankCode.trim() === ownBankCode ? 'intra' : 'inter';
  }

  async listBanks(): Promise<ProviderBank[]> {
    const { walletBaseUrl } = this.configService.get('vfd', { infer: true });
    const response = await this.authorizedFetch(`${walletBaseUrl}/bank`);
    const body = (await response
      .json()
      .catch(() => null)) as VfdBankListResponse | null;

    if (!response.ok || !body || body.status !== '00') {
      this.logger.error(
        `VFD bank list failed: ${response.status} ${safeJson(body)}`,
      );
      throw new ServiceUnavailableException(
        'Unable to fetch the bank list right now. Please try again.',
      );
    }
    return normalizeVfdBankList(body.data);
  }

  // Fetches the "From" side of a transfer payload fresh, per VFD's own
  // documented golden path ("call the account enquiry API to get the From
  // details for the transfer payload") — not read from Address.
  // providerMetadata, since that's a snapshot from account-creation time and
  // this needs current accountId/clientId/balance-holder identity.
  async getAccountDetails(
    accountNumber?: string,
  ): Promise<ProviderAccountDetails> {
    const { walletBaseUrl } = this.configService.get('vfd', { infer: true });
    const qs = accountNumber
      ? `?accountNumber=${encodeURIComponent(accountNumber)}`
      : '';
    const response = await this.authorizedFetch(
      `${walletBaseUrl}/account/enquiry${qs}`,
    );
    const body = (await response
      .json()
      .catch(() => null)) as VfdAccountEnquiryResponse | null;

    if (
      !response.ok ||
      !body ||
      body.status !== '00' ||
      !body.data?.accountNo
    ) {
      this.logger.error(
        `VFD account enquiry failed: ${response.status} ${safeJson(body)}`,
      );
      throw new ServiceUnavailableException(
        'Unable to fetch account details right now. Please try again.',
      );
    }
    return {
      accountNumber: body.data.accountNo,
      accountId: body.data.accountId ?? '',
      clientId: body.data.clientId ?? '',
      clientName: body.data.client ?? '',
      bvn: body.data.bvn ?? null,
      balance: body.data.accountBalance ?? null,
    };
  }

  async lookupTransferRecipient(
    input: ProviderTransferRecipientInput,
  ): Promise<ProviderTransferRecipient> {
    const { walletBaseUrl } = this.configService.get('vfd', { infer: true });
    const params = new URLSearchParams({
      accountNo: input.accountNumber,
      bank: input.bankCode,
      transfer_type: input.transferType,
    });
    const response = await this.authorizedFetch(
      `${walletBaseUrl}/transfer/recipient?${params.toString()}`,
    );
    const body = (await response
      .json()
      .catch(() => null)) as VfdRecipientResponse | null;

    if (body?.status === '104') {
      throw new BadRequestException('Beneficiary account not found');
    }
    if (!response.ok || !body || body.status !== '00' || !body.data) {
      this.logger.error(
        `VFD recipient lookup failed: ${response.status} ${safeJson(body)}`,
      );
      throw new ServiceUnavailableException(
        'Unable to resolve transfer recipient',
      );
    }
    return {
      name: body.data.name ?? null,
      clientId: body.data.clientId ?? null,
      bvn: body.data.bvn ?? null,
      accountNumber: body.data.account?.number ?? input.accountNumber,
      accountId: body.data.account?.id ?? null,
      bankName: body.data.bank ?? null,
      currency: body.data.currency ?? null,
    };
  }

  async initiateTransfer(
    input: ProviderInitiateTransferInput,
  ): Promise<ProviderTransferResult> {
    const { walletBaseUrl } = this.configService.get('vfd', { infer: true });

    // VFD's docs show amount as a plain numeric string with no stated unit
    // — same ambiguity as the inward-credit webhook (webhooks.service.ts's
    // parseAmount); assumed naira, unconfirmed against a real sandbox
    // transfer. Our own internal representation is naira decimal too now,
    // so this is a straight format, not a unit conversion.
    const amountNaira = input.amount.toFixed(2);
    const signature = sha512(
      `${input.from.accountNumber}${input.to.accountNumber}`,
    );
    // toSavingsId/toSession share the same source field (recipient-enquiry's
    // account.id) — VFD's field table just marks which one is REQUIRED per
    // transfer type, not that the other must be blank, so both are sent.
    const payload = {
      fromAccount: input.from.accountNumber,
      // Pool implementation: `from*` is the pool account (VFD rejects any
      // other source with 99 "Invalid source"); the customer's own
      // sub-account rides along as uniqueSenderAccountId.
      uniqueSenderAccountId: input.senderAccountId ?? '',
      fromClientId: input.from.clientId,
      fromClient: input.from.clientName,
      fromSavingsId: input.from.accountId,
      fromBvn: input.from.bvn ?? '',
      toClientId: input.to.clientId ?? '',
      toClient: input.to.name ?? '',
      toSavingsId: input.to.accountId ?? '',
      toSession: input.to.accountId ?? '',
      toBvn: input.to.bvn ?? '',
      toAccount: input.to.accountNumber,
      toBank: input.bankCode,
      signature,
      amount: amountNaira,
      remark: input.narration,
      transferType: input.transferType,
      reference: input.reference,
    };

    let response: Response;
    try {
      response = await this.authorizedFetch(`${walletBaseUrl}/transfer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      // Network-level failure — we genuinely don't know if VFD received/
      // processed this. Never assume failure here; only TSQ can tell us.
      this.logger.error(
        `VFD transfer request threw for reference ${input.reference}: ${(err as Error).message}`,
      );
      return {
        outcome: 'REQUERY',
        providerReference: input.reference,
        externalId: null,
        providerStatusCode: null,
        rawPayload: null,
      };
    }

    const body = (await response
      .json()
      .catch(() => null)) as VfdTransferResponse | null;
    const classification = classifyVfdTransferResponse(body?.status);
    return {
      outcome: resolveVfdOutcome(classification),
      providerReference: body?.data?.reference ?? input.reference,
      externalId: body?.data?.sessionId ?? null,
      providerStatusCode: body?.status ?? null,
      rawPayload: (body as Record<string, unknown> | null) ?? null,
    };
  }

  async queryTransferStatus(
    reference: string,
  ): Promise<ProviderTransferResult> {
    const { walletBaseUrl } = this.configService.get('vfd', { infer: true });

    let response: Response;
    try {
      response = await this.authorizedFetch(
        `${walletBaseUrl}/transactions?reference=${encodeURIComponent(reference)}`,
      );
    } catch (err) {
      this.logger.error(
        `VFD TSQ request threw for reference ${reference}: ${(err as Error).message}`,
      );
      return {
        outcome: 'REQUERY',
        providerReference: reference,
        externalId: null,
        providerStatusCode: null,
        rawPayload: null,
      };
    }

    const body = (await response
      .json()
      .catch(() => null)) as VfdTransactionStatusResponse | null;

    if (body?.status === '108') {
      // "No Transaction!" — VFD has no record of this reference at all.
      // This code isn't part of the transactionStatus table (that table
      // describes a transaction VFD DOES know about) — treat it as a
      // confirmed, terminal failure rather than retrying forever on a
      // reference that will never resolve.
      return {
        outcome: 'FAILED',
        providerReference: reference,
        externalId: null,
        providerStatusCode: body.status,
        rawPayload: body as Record<string, unknown>,
      };
    }

    const code = body?.data?.transactionStatus ?? null;
    const classification = classifyVfdTransactionStatus(code);
    return {
      outcome: resolveVfdOutcome(classification),
      providerReference: reference,
      externalId: body?.data?.sessionId ?? null,
      providerStatusCode: code,
      rawPayload: (body as Record<string, unknown> | null) ?? null,
    };
  }

  // ---- Bills payment ------------------------------------------------------

  private async billsGet<T extends { status?: string }>(
    path: string,
    what: string,
  ): Promise<T> {
    const { billsBaseUrl } = this.configService.get('vfd', { infer: true });
    const response = await this.authorizedFetch(`${billsBaseUrl}${path}`);
    const body = (await response.json().catch(() => null)) as T | null;
    if (!response.ok || !body || body.status !== '00') {
      this.logger.error(
        `VFD bills ${what} failed: ${response.status} ${safeJson(body)}`,
      );
      throw new ServiceUnavailableException(
        `Unable to ${what} right now. Please try again.`,
      );
    }
    return body;
  }

  async listBillCategories(): Promise<string[]> {
    const body = await this.billsGet<VfdBillCategoryResponse>(
      '/billercategory',
      'load bill categories',
    );
    return (body.data ?? [])
      .map((row) => row.category)
      .filter((name): name is string => !!name);
  }

  async listBillers(category?: string): Promise<ProviderBiller[]> {
    const qs = category ? `?categoryName=${encodeURIComponent(category)}` : '';
    const body = await this.billsGet<VfdBillerListResponse>(
      `/billerlist${qs}`,
      'load billers',
    );
    const billers: ProviderBiller[] = [];
    for (const row of body.data ?? []) {
      if (!row.id || !row.name || !row.division || !row.product) continue;
      const fee =
        row.convenienceFee === null || row.convenienceFee === undefined
          ? null
          : String(row.convenienceFee).trim();
      billers.push({
        id: row.id,
        name: row.name,
        division: row.division,
        product: String(row.product),
        category: row.category ?? '',
        convenienceFee: fee && Number(fee) > 0 ? fee : null,
      });
    }
    return billers;
  }

  async listBillItems(
    biller: Pick<ProviderBiller, 'id' | 'division' | 'product'>,
  ): Promise<ProviderBillItem[]> {
    const params = new URLSearchParams({
      billerId: biller.id,
      divisionId: biller.division,
      productId: biller.product,
    });
    const body = await this.billsGet<VfdBillerItemsResponse>(
      `/billerItems?${params.toString()}`,
      'load bill items',
    );
    const items: ProviderBillItem[] = [];
    for (const row of body.data?.paymentitems ?? []) {
      if (!row.paymentCode) continue;
      const fixed = row.isAmountFixed;
      items.push({
        paymentCode: row.paymentCode,
        name: row.paymentitemname ?? row.paymentCode,
        amount:
          row.amount === null || row.amount === undefined
            ? null
            : String(row.amount),
        isAmountFixed: fixed === true || String(fixed).toLowerCase() === 'true',
        productId:
          row.productId === null || row.productId === undefined
            ? null
            : String(row.productId),
        division: row.division ? String(row.division) : null,
      });
    }
    return items;
  }

  // false = VFD says the customer id is invalid ("99"). Anything else
  // unexpected is an outage, not a verdict on the customer, so it throws.
  async validateBillCustomer(input: {
    customerId: string;
    biller: Pick<ProviderBiller, 'id' | 'division'>;
    paymentItem: string;
  }): Promise<ProviderCustomerValidation> {
    const { billsBaseUrl } = this.configService.get('vfd', { infer: true });
    const params = new URLSearchParams({
      divisionId: input.biller.division,
      paymentItem: input.paymentItem,
      customerId: input.customerId,
      billerId: input.biller.id,
    });
    const response = await this.authorizedFetch(
      `${billsBaseUrl}/customervalidate?${params.toString()}`,
    );
    const body = (await response.json().catch(() => null)) as {
      status?: string;
      data?: unknown;
    } | null;
    if (body?.status === '00') {
      const info = extractCustomerInfo(body.data);
      // Field names only (never values): VFD doesn't document what a live
      // biller returns here, so this is how we learn it without logging PII.
      this.logger.log(
        `VFD bills validation ok for ${input.biller.id}: data fields [${Object.keys(
          (body.data as object) ?? {},
        ).join(', ')}]`,
      );
      return { valid: true, ...info };
    }
    if (body?.status === '99') {
      return { valid: false, name: null, address: null, details: [] };
    }
    this.logger.error(
      `VFD bills customer validation failed: ${response.status} ${safeJson(body)}`,
    );
    throw new ServiceUnavailableException(
      'Unable to validate the customer right now. Please try again.',
    );
  }

  async payBill(input: ProviderBillPayInput): Promise<ProviderBillResult> {
    const { billsBaseUrl } = this.configService.get('vfd', { infer: true });
    const payload = {
      customerId: input.customerId,
      amount: input.amount.toDecimalPlaces(2).toString(),
      division: input.biller.division,
      paymentItem: input.paymentItem,
      productId: input.biller.product,
      billerId: input.biller.id,
      reference: input.reference,
      // Optional in the docs (mandatory only for some billers, e.g. IKEDC) —
      // omitted rather than sent blank when we have none.
      phoneNumber: input.phoneNumber?.trim() || undefined,
    };
    // What we actually sent, minus anything identifying (customer id and
    // phone are masked) — the request was never visible before, which made a
    // provider rejection impossible to compare against the docs.
    this.logger.log(
      `VFD bill pay request: ${JSON.stringify({
        ...payload,
        customerId: maskTail(payload.customerId),
        ...(payload.phoneNumber
          ? { phoneNumber: maskTail(payload.phoneNumber) }
          : {}),
      })}`,
    );

    let response: Response;
    try {
      response = await this.authorizedFetch(`${billsBaseUrl}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      // Network failure — the purchase may or may not have happened.
      this.logger.error(
        `VFD bill pay threw for reference ${input.reference}: ${(err as Error).message}`,
      );
      return {
        outcome: 'REQUERY',
        providerStatusCode: null,
        token: null,
        extraTokens: [],
        rawPayload: null,
      };
    }

    const body = (await response
      .json()
      .catch(() => null)) as VfdBillPayResponse | null;
    if (body?.status !== '00') {
      // The provider's own reason ("Not in the recent documentation" etc.) —
      // what support needs, and it was otherwise only visible in the database.
      this.logger.warn(
        `VFD bill pay ${input.reference} for ${input.biller.id} returned ${body?.status ?? 'no status'}: ${body?.message ?? 'no message'} (HTTP ${response.status}, body fields [${Object.keys(body ?? {}).join(', ')}], data fields [${Object.keys((body?.data as object) ?? {}).join(', ')}])`,
      );
    }
    const issued = extractBillTokens(body?.data);
    return {
      outcome: this.billOutcome(body?.status),
      providerStatusCode: body?.status ?? null,
      token: issued.token,
      extraTokens: issued.extras,
      details: extractBillDetails(body?.data),
      rawPayload: (body as Record<string, unknown> | null) ?? null,
    };
  }

  async queryBillStatus(reference: string): Promise<ProviderBillResult> {
    const { billsBaseUrl } = this.configService.get('vfd', { infer: true });
    let response: Response;
    try {
      response = await this.authorizedFetch(
        `${billsBaseUrl}/transactionStatus?transactionId=${encodeURIComponent(reference)}`,
      );
    } catch (err) {
      this.logger.error(
        `VFD bill status threw for reference ${reference}: ${(err as Error).message}`,
      );
      return {
        outcome: 'REQUERY',
        providerStatusCode: null,
        token: null,
        extraTokens: [],
        rawPayload: null,
      };
    }
    const body = (await response
      .json()
      .catch(() => null)) as VfdBillStatusResponse | null;

    if (body?.status === '108') {
      // "No Transaction!" — VFD never received it; same stance as
      // queryTransferStatus: terminal, safe to refund.
      return {
        outcome: 'FAILED',
        providerStatusCode: '108',
        token: null,
        extraTokens: [],
        rawPayload: body as Record<string, unknown>,
      };
    }
    const code = body?.data?.transactionStatus ?? null;
    // Field names only (no values): shows which receipt lines VFD really sends.
    this.logger.log(
      `VFD bill status ${reference}: data fields [${Object.keys((body?.data as object) ?? {}).join(', ')}]`,
    );
    const issued = extractBillTokens(body?.data);
    return {
      outcome: this.billOutcome(code),
      providerStatusCode: code,
      token: issued.token,
      extraTokens: issued.extras,
      details: extractBillDetails(body?.data),
      rawPayload: (body as Record<string, unknown> | null) ?? null,
    };
  }

  // Bills response codes: 00 successful, 99 failed (reversal required), 09
  // pending. Anything unrecognised or missing is treated as pending — verify,
  // never guess.
  private billOutcome(
    code: string | null | undefined,
  ): ProviderBillResult['outcome'] {
    if (code === '00') return 'SUCCESSFUL';
    if (code === '99') return 'FAILED';
    return 'REQUERY';
  }
}
