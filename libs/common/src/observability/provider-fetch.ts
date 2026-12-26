import { Logger } from '@nestjs/common';
import { REDACTED, sanitizeText } from '../logging/redact';
import { telemetryEnabled } from './telemetry-enabled';

// Provider fields whose VALUE may be logged. Every other field shows up by name
// with its value hidden, so something new from a provider can never leak.
// Compared case- and separator-insensitively.
const VISIBLE = new Set(
  `status statusCode state success valid message error errors type event
  amount fee itemFee convenienceFee totalFee rate exchangeRate currency
  currencyType fromCurrency toCurrency recipientCurrency marketPair network
  reference transactionId txnId id transactionStatus transactionType
  transactionDate transferType bank bankCode toBank fromBank
  billerId division divisionId product productId productCode paymentItem
  paymentCode category categoryName isAmountFixed currentTier validityTime
  expiresIn channel targetChannel paymentPurpose`
    .split(/\s+/)
    .map(normalise),
);
const MAX_ITEMS = 3;
const MAX_TEXT = 300;
const MAX_LOGGED = 4_000;
const MAX_PARSED = 500_000;

const logger = new Logger('Provider');

function normalise(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function mask(value: unknown, key = ''): unknown {
  // Blank stays visible: "we sent nothing" is often the answer.
  if (value === null || value === undefined || value === '') return value;
  if (Array.isArray(value)) {
    const shown = value.slice(0, MAX_ITEMS).map((v) => mask(v, key));
    return value.length > MAX_ITEMS
      ? [...shown, `… ${value.length - MAX_ITEMS} more`]
      : shown;
  }
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, mask(v, k)]),
    );
  }
  if (!VISIBLE.has(normalise(key))) return REDACTED;
  return typeof value === 'string'
    ? sanitizeText(value).slice(0, MAX_TEXT)
    : value;
}

// As one JSON string, so a big reply doesn't become hundreds of log fields.
function describe(text: string): string {
  if (!text) return '(empty)';
  if (text.length > MAX_PARSED) return `(${text.length} characters)`;
  try {
    return JSON.stringify(mask(JSON.parse(text))).slice(0, MAX_LOGGED);
  } catch {
    return `(not JSON, ${text.length} characters)`;
  }
}

async function logExchange(
  provider: string,
  url: string,
  init: RequestInit,
  startedAt: number,
  result: Response | Error,
): Promise<void> {
  const durationMs = Date.now() - startedAt;
  // Copied before the caller reads the body; this runs up to the first await
  // before the response is handed back.
  const reply = result instanceof Error ? null : result.clone().text();
  const { pathname, searchParams } = new URL(url);
  const path = sanitizeText(decodeURIComponent(pathname));
  const method = init.method ?? 'GET';
  const entry = {
    provider,
    method,
    path,
    durationMs,
    query: JSON.stringify(mask(Object.fromEntries(searchParams))),
    request: typeof init.body === 'string' ? describe(init.body) : '(empty)',
  };
  if (result instanceof Error) {
    logger.warn({
      ...entry,
      msg: `${provider} ${method} ${path} -> no reply`,
      failure: sanitizeText(`${result.name}: ${result.message}`),
    });
    return;
  }
  const response = await reply!.then(describe, () => '(could not be read)');
  logger.log({
    ...entry,
    msg: `${provider} ${method} ${path} -> ${result.status}`,
    statusCode: result.status,
    response,
  });
}

/**
 * `fetch` for calls to outside providers: also logs the request and the reply,
 * redacted, when central logging is on. Logging never delays, changes or fails
 * the call.
 */
export async function providerFetch(
  provider: string,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  if (!telemetryEnabled()) return fetch(url, init);
  const startedAt = Date.now();
  try {
    const response = await fetch(url, init);
    void logExchange(provider, url, init, startedAt, response).catch(() => {});
    return response;
  } catch (err) {
    void logExchange(provider, url, init, startedAt, err as Error).catch(
      () => {},
    );
    throw err;
  }
}
