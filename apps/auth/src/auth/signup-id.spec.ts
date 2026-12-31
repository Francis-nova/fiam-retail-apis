import { AuthService } from './auth.service';
import { OtpPurpose } from '../otp/entities/otp.entity';

const NIN = '23747281332';
const BVN = '22222222270';
const DOB = '1994-04-05';

function setup(signupIdType: 'bvn' | 'nin', overrides: object = {}) {
  const user: Record<string, unknown> = {
    id: 'u1',
    firstName: 'Dan',
    lastName: 'Raul',
    phone: '2348030000000',
    emailVerifiedAt: new Date(),
    phoneVerifiedAt: new Date(),
    transactionPinHash: 'hash',
    ...overrides,
  };
  const set = (values: object) => {
    Object.assign(user, values);
    return Promise.resolve();
  };
  const users = {
    signupIdType: () => Promise.resolve(signupIdType),
    findById: () => Promise.resolve(user),
    findByBvn: jest.fn().mockResolvedValue(null),
    findByNin: jest.fn().mockResolvedValue(null),
    setBvn: (_: string, bvn: string) => set({ bvn }),
    setSignupNin: (_: string, nin: string) => set({ nin }),
    setDateOfBirth: (_: string, dateOfBirth: string) => set({ dateOfBirth }),
    markBvnVerified: () => set({ bvnVerifiedAt: new Date() }),
    markSignupNinVerified: () => set({ signupNinVerifiedAt: new Date() }),
    claimPaymentAccountProvisioning: () => Promise.resolve(true),
  };
  const otp = {
    generate: jest.fn().mockResolvedValue('123456'),
    verify: jest.fn().mockResolvedValue(true),
  };
  const matched = { matched: true, dob: '05-04-1994' };
  const bvnProvider = { verify: jest.fn().mockResolvedValue(matched) };
  const ninProvider = { verify: jest.fn().mockResolvedValue(matched) };
  const publisher = { requestNgnAccountProvisioning: jest.fn() };
  const none = {} as never;
  const service = new AuthService(
    users as never,
    none,
    otp as never,
    none,
    none,
    none,
    none,
    bvnProvider,
    ninProvider,
    none,
    publisher as never,
    { requestSms: jest.fn() } as never,
    { kycCompleted: jest.fn() } as never,
    none,
  );
  return { service, user, users, otp, bvnProvider, ninProvider, publisher };
}

describe('sign-up ID switch', () => {
  it('nin: verifies the NIN and opens the bank account with it', async () => {
    const t = setup('nin');
    await t.service.submitNin('u1', NIN, DOB);
    expect(t.otp.generate).toHaveBeenCalledWith(
      'u1',
      OtpPurpose.NIN_VERIFICATION,
    );

    const progress = await t.service.verifyNinOtp('u1', '123456');
    // Installed apps read bvnVerified to move past the ID screen.
    expect(progress.bvnVerified).toBe(true);
    expect(progress.onboardingComplete).toBe(true);
    // Must not count as the Tier 3 liveness check.
    expect(t.user.ninVerifiedAt).toBeUndefined();

    const [message] = t.publisher.requestNgnAccountProvisioning.mock
      .calls[0] as [Record<string, unknown>];
    expect(message).toMatchObject({ nin: NIN, dateOfBirth: DOB });
    expect(message).not.toHaveProperty('bvn');
  });

  it('bvn: still works as before', async () => {
    const t = setup('bvn');
    await t.service.submitBvn('u1', BVN, DOB);
    await t.service.verifyBvnOtp('u1', '123456');
    const [message] = t.publisher.requestNgnAccountProvisioning.mock
      .calls[0] as [Record<string, unknown>];
    expect(message).toMatchObject({ bvn: BVN });
    expect(message).not.toHaveProperty('nin');
  });

  it('refuses the ID that is switched off, before any lookup', async () => {
    const nin = setup('nin');
    await expect(nin.service.submitBvn('u1', BVN, DOB)).rejects.toMatchObject({
      response: { code: 'SIGNUP_ID_TYPE' },
    });
    expect(nin.bvnProvider.verify).not.toHaveBeenCalled();
    const bvn = setup('bvn');
    await expect(bvn.service.submitNin('u1', NIN, DOB)).rejects.toMatchObject({
      response: { code: 'SIGNUP_ID_TYPE' },
    });
    expect(bvn.ninProvider.verify).not.toHaveBeenCalled();
  });

  it('never opens an account with an ID whose code was not entered', async () => {
    // Submitted a BVN, then the switch moved to NIN before they finished.
    const t = setup('nin', { bvn: BVN });
    await t.service.submitNin('u1', NIN, DOB);
    await t.service.verifyNinOtp('u1', '123456');
    const [message] = t.publisher.requestNgnAccountProvisioning.mock
      .calls[0] as [Record<string, unknown>];
    expect(message).not.toHaveProperty('bvn');
  });

  it('refuses a NIN in use, a wrong date of birth, and a second ID', async () => {
    const taken = setup('nin');
    taken.users.findByNin.mockResolvedValue({ id: 'someone-else' });
    await expect(taken.service.submitNin('u1', NIN, DOB)).rejects.toThrow(
      'already linked',
    );
    await expect(
      setup('nin').service.submitNin('u1', NIN, '1994-05-04'),
    ).rejects.toThrow('Date of birth does not match');
    const done = setup('nin', { bvnVerifiedAt: new Date(), bvn: BVN });
    await expect(done.service.submitNin('u1', NIN, DOB)).rejects.toThrow(
      'already verified',
    );
  });
});
