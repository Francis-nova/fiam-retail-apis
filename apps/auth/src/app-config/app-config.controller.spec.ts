import { AppConfigController } from './app-config.controller';

describe('AppConfigController', () => {
  it('returns the Android version requirement and sign-up ID', async () => {
    const android = {
      minVersionCode: 18,
      latestVersionCode: 19,
      storeUrl: 'https://play.google.com/store/apps/details?id=com.usefiam',
    };
    const controller = new AppConfigController(
      { get: () => android } as never,
      { signupIdType: () => Promise.resolve('nin') } as never,
    );

    expect(await controller.get()).toEqual({ android, signupIdType: 'nin' });
  });
});
