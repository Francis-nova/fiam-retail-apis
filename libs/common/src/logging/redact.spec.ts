import { REDACTED, redact } from './redact';

describe('redact', () => {
  it.each([
    'phoneNumber',
    'phone_number',
    'customerPhone',
    'mobileNo',
    'emailAddress',
    'bvnNumber',
    'nin',
    'pin',
    'accountNumber',
    'originator_account_name',
    'customerName',
    'name',
    'accessToken',
    'otpCode',
  ])('hides %s', (key) => {
    expect(redact({ data: [{ [key]: 'x' }] })).toEqual({
      data: [{ [key]: REDACTED }],
    });
  });

  it('keeps fields that only describe the outcome', () => {
    const value = {
      status: '00',
      statusCode: 400,
      bankCode: '058',
      amount: '10',
      shipping: 'x',
    };
    expect(redact(value)).toEqual(value);
  });
});
