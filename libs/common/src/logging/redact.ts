// Log-safety helpers. Anything that could identify a customer or unlock an
// account must never reach a log line — logs are copied to third-party
// tooling and retained far longer than the data itself should be.
export const REDACTED = '[REDACTED]';

// Matched against key names, case- and separator-insensitively
// (`account_number`, `accountNumber` and `AccountNo` all normalise the same).
// Distinctive words are sensitive anywhere in a key: `phoneNumber`, `bvnHash`.
const SENSITIVE_WORDS = [
  'password',
  'secret',
  'token',
  'authorization',
  'apikey',
  'cookie',
  'bvn',
  'phone',
  'mobile',
  'msisdn',
  'email',
  'address',
  'accountno',
  'accountnumber',
  'beneficiaryaccount',
  'dateofbirth',
  'liveness',
  'selfie',
];
// Short words match only at the end of a key, so `pin` doesn't hit `shipping`.
// `name` also covers company names (bankName): better too much than too little.
const SENSITIVE_ENDINGS = [
  'pin',
  'otp',
  'code',
  'nin',
  'ninnumber',
  'dob',
  'name',
];
// End in `code` but only say what happened, or which bank.
const SAFE_KEYS = ['statuscode', 'providerstatuscode', 'bankcode'];

export function isSensitiveKey(key: string): boolean {
  const k = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SAFE_KEYS.includes(k)) return false;
  return (
    SENSITIVE_WORDS.some((w) => k.includes(w)) ||
    SENSITIVE_ENDINGS.some((w) => k.endsWith(w))
  );
}

// Deep-copies `value`, replacing the value of any sensitive key.
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        isSensitiveKey(k) ? REDACTED : redact(v, depth + 1),
      ]),
    );
  }
  return value;
}

// For `${...}` inside log messages: provider/response bodies.
export function safeJson(value: unknown): string {
  try {
    return JSON.stringify(redact(value));
  } catch {
    return REDACTED;
  }
}

// Strips what could identify a customer or unlock something: credentials in
// URLs, bearer tokens, JWTs, emails and long digit runs (BVN, NIN, phone and
// account numbers). Digits inside ids like a UUID are left alone.
export function sanitizeText(text: string): string {
  return text
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[credentials]@')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [token]')
    .replace(
      /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g,
      '[jwt]',
    )
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/(?<![\w-])\d{10,}(?![\w-])/g, '[digits]');
}
