import { Logger } from '@nestjs/common';
import { providerFetch } from './provider-fetch';

const reply = {
  status: '01',
  message: 'No account 0123456789',
  data: { client: 'ADA OBI', accountNo: '0123456789', bvn: '22412345678' },
};
const call = () =>
  providerFetch('VFD', 'https://vfd.test/w/22412345678?bank=058&accountNo=01', {
    method: 'POST',
    headers: { AccessToken: 'HEADERSECRET' },
    body: JSON.stringify({ amount: '500', remark: 'rent', toBvn: '' }),
  });
const settle = () => new Promise((r) => setTimeout(r, 10));

describe('providerFetch', () => {
  const realFetch = global.fetch;
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://collector:4318';
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    global.fetch = jest.fn(() =>
      Promise.resolve(new Response(JSON.stringify(reply), { status: 401 })),
    );
  });

  afterEach(() => {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it('logs both sides with only approved values, and leaves the body readable', async () => {
    const response = await call();
    expect(await response.json()).toEqual(reply);
    await settle();
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        msg: 'VFD POST /w/[digits] -> 401',
        query: '{"bank":"058","accountNo":"[REDACTED]"}',
        request: '{"amount":"500","remark":"[REDACTED]","toBvn":""}',
        response:
          '{"status":"01","message":"No account [digits]","data":{"client":"[REDACTED]","accountNo":"[REDACTED]","bvn":"[REDACTED]"}}',
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('HEADERSECRET');
  });

  it('logs and rethrows a network failure', async () => {
    const error = new Error('timeout');
    global.fetch = jest.fn().mockRejectedValue(error);
    await expect(call()).rejects.toBe(error);
    await settle();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ failure: 'Error: timeout' }),
    );
  });

  it('never breaks the call when logging fails', async () => {
    const odd = { ok: true, status: 200 } as Response; // no clone()
    global.fetch = jest.fn().mockResolvedValue(odd);
    expect(await call()).toBe(odd);
    await settle();
  });

  it('shortens long lists and says nothing about replies that are not JSON', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        new Response('[{"id":1},{"id":2},{"id":3},{"id":4}]'),
      )
      .mockResolvedValueOnce(new Response('<b>ADA OBI</b>'));
    await call();
    await call();
    await settle();
    const [first, second] = log.mock.calls.map(
      ([entry]) => (entry as { response: string }).response,
    );
    expect(first).toBe('[{"id":1},{"id":2},{"id":3},"… 1 more"]');
    expect(second).toBe('(not JSON, 14 characters)');
  });

  it('is plain fetch when central logging is off', async () => {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    await call();
    await settle();
    expect(log).not.toHaveBeenCalled();
  });
});
