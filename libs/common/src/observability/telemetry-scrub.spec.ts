import type { ReadWriteLogRecord } from '@opentelemetry/sdk-logs';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import { ScrubLogProcessor, ScrubSpanProcessor } from './telemetry-scrub';

it('removes query strings, client IPs and customer data from spans', () => {
  const span = {
    attributes: {
      'url.full': 'https://vfd.test/enquiry/0123456789?bvn=22412345678',
      'url.query': 'bvn=22412345678',
      'client.address': '102.89.1.1',
      'http.response.status_code': 200,
    },
    events: [{ attributes: { 'exception.message': 'dup a.b@c.com' } }],
    status: { code: 2, message: 'Key (phone)=(08012345678)' },
  };
  new ScrubSpanProcessor().onEnd(span as unknown as ReadableSpan);
  expect(span).toEqual({
    attributes: {
      'url.full': 'https://vfd.test/enquiry/[digits]',
      'http.response.status_code': 200,
    },
    events: [{ attributes: { 'exception.message': 'dup [email]' } }],
    status: { code: 2, message: 'Key (phone)=([digits])' },
  });
});

it('removes customer data from logs by key and by content', () => {
  const setAttributes = jest.fn();
  const setBody = jest.fn();
  new ScrubLogProcessor().onEmit({
    attributes: { service: 'auth', user: { phoneNumber: '1' }, to: 'a@b.co' },
    body: 'sent to 08012345678',
    setAttributes,
    setBody,
  } as unknown as ReadWriteLogRecord);
  expect(setAttributes).toHaveBeenCalledWith({
    service: 'auth',
    user: { phoneNumber: '[REDACTED]' },
    to: '[email]',
  });
  expect(setBody).toHaveBeenCalledWith('sent to [digits]');
});
