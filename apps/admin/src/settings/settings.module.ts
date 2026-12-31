import { Module } from '@nestjs/common';
import { InternalHttpModule } from '../common/internal-http.module';
import { SettingsController } from './settings.controller';
import { SignupIdController } from './signup-id.controller';

@Module({
  imports: [InternalHttpModule],
  controllers: [SettingsController, SignupIdController],
})
export class SettingsModule {}
