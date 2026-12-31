import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthConfig } from '../config/configuration';
import { UsersService } from '../users/users.service';

// Public (no JWT): the app asks this before anyone is signed in, to learn
// whether the installed build is still allowed to run and which ID sign-up
// asks for.
@Controller('app-config')
export class AppConfigController {
  constructor(
    private readonly config: ConfigService<AuthConfig, true>,
    private readonly users: UsersService,
  ) {}

  @Get()
  async get() {
    return {
      android: this.config.get('appVersion.android', { infer: true }),
      signupIdType: await this.users.signupIdType(),
    };
  }
}
