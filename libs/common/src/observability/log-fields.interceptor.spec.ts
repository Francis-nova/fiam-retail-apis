import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  Logger,
} from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import { LogFields, LogFieldsInterceptor } from './log-fields.interceptor';

class PayController {
  @LogFields({ request: ['amount', 'note'], response: ['id', 'nested'] })
  pay(this: void) {}

  plain(this: void) {}
}

const body = { pin: '1234', amount: '500', note: 'call 08012345678', extra: 1 };

function run(handler: 'pay' | 'plain', result: CallHandler) {
  const context = {
    getHandler: () => PayController.prototype[handler],
    getClass: () => PayController,
    switchToHttp: () => ({ getRequest: () => ({ method: 'POST', body }) }),
  } as unknown as ExecutionContext;
  return lastValueFrom(new LogFieldsInterceptor().intercept(context, result));
}

describe('LogFieldsInterceptor', () => {
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://collector:4318';
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    jest.restoreAllMocks();
  });

  it('logs only approved plain fields and returns the response untouched', async () => {
    const response = { id: 'tx1', nested: { bvn: '1' }, accountName: 'Ada' };
    expect(await run('pay', { handle: () => of(response) })).toBe(response);
    expect(log).toHaveBeenCalledWith({
      msg: 'PayController.pay',
      request: { amount: '500', note: 'call [digits]' },
      response: { id: 'tx1' },
    });
  });

  it('logs the failure and rethrows it', async () => {
    const error = new BadRequestException('No account 0123456789');
    await expect(
      run('pay', { handle: () => throwError(() => error) }),
    ).rejects.toBe(error);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        failure: { statusCode: 400, message: 'No account [digits]' },
      }),
    );
  });

  it('stays silent for unapproved routes and when telemetry is off', async () => {
    await run('plain', { handle: () => of({ id: 1 }) });
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    await run('pay', { handle: () => of({ id: 1 }) });
    expect(log).not.toHaveBeenCalled();
  });

  it('refuses to approve a sensitive field', () => {
    expect(() => LogFields({ request: ['amount', 'pin'] })).toThrow('pin');
    expect(() => LogFields({ response: ['phoneNumber'] })).toThrow(
      'phoneNumber',
    );
  });
});
