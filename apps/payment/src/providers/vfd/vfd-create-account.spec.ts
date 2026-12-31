import { VfdPaymentProvider } from './vfd-payment.provider';

describe('VfdPaymentProvider.createAccount request', () => {
  const person = {
    dateOfBirth: '1994-04-05',
    firstName: 'Dan',
    lastName: 'Raul',
  };

  async function requestedUrl(id: { bvn: string } | { nin: string }) {
    const provider = new VfdPaymentProvider({
      get: () => ({ walletBaseUrl: 'https://vfd.test' }),
    } as never);
    const authorizedFetch = jest.fn().mockResolvedValue({
      json: () =>
        Promise.resolve({ status: '00', data: { accountNo: '1000000001' } }),
    });
    (provider as unknown as { authorizedFetch: unknown }).authorizedFetch =
      authorizedFetch;
    await provider.createAccount({ ...person, ...id });
    return (authorizedFetch.mock.calls[0] as [string])[0];
  }

  it('opens an account with a NIN, date as YYYY-MM-DD', async () => {
    expect(await requestedUrl({ nin: '23747281332' })).toBe(
      'https://vfd.test/client/tiers/individual?nin=23747281332&dateOfBirth=1994-04-05',
    );
  });

  it('opens an account with a BVN, date as DD-Mon-YYYY', async () => {
    expect(await requestedUrl({ bvn: '22222222270' })).toBe(
      'https://vfd.test/client/create?bvn=22222222270&dateOfBirth=05-Apr-1994',
    );
  });
});
