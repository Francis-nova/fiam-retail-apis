import type { Attributes } from '@opentelemetry/api';
import type {
  LogRecordProcessor,
  ReadWriteLogRecord,
} from '@opentelemetry/sdk-logs';
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace';
import { redact, sanitizeText } from '../logging/redact';

// The last stop before telemetry leaves the process: whatever a library or a
// log line put in, customer data is removed here.

const URL_KEYS = ['url.full', 'http.url', 'http.target'];
const DROPPED_KEYS = ['url.query', 'client.address', 'http.client_ip'];

function sanitizeDeep(value: unknown): unknown {
  if (typeof value === 'string') return sanitizeText(value);
  if (Array.isArray(value)) return value.map(sanitizeDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, sanitizeDeep(v)]),
    );
  }
  return value;
}

function scrubAttributes(attributes: Attributes = {}): void {
  for (const key of DROPPED_KEYS) delete attributes[key];
  for (const [key, value] of Object.entries(attributes)) {
    const clean =
      URL_KEYS.includes(key) && typeof value === 'string'
        ? value.split('?')[0]
        : value;
    attributes[key] = sanitizeDeep(clean);
  }
}

export class ScrubSpanProcessor implements SpanProcessor {
  onStart(): void {}

  onEnd(span: ReadableSpan): void {
    scrubAttributes(span.attributes);
    for (const event of span.events) scrubAttributes(event.attributes);
    if (span.status.message) {
      span.status.message = sanitizeText(span.status.message);
    }
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

export class ScrubLogProcessor implements LogRecordProcessor {
  onEmit(record: ReadWriteLogRecord): void {
    // Unlike span attributes, these keys come from our own code, so the
    // key-name rules apply as well.
    record.setAttributes(sanitizeDeep(redact(record.attributes)) as Attributes);
    if (record.body !== undefined) {
      record.setBody(sanitizeDeep(redact(record.body)));
    }
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
