import { LogFields } from '@app/common';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import {
  AuthenticatedStaff,
  ClientIp,
  CurrentStaff,
} from '../auth/current-staff.decorator';
import { StaffRole } from '../staff/entities/staff-user.entity';
import { AuditService } from '../audit/audit.service';
import { InternalHttp } from '../common/internal-http.service';

type SignupIdType = 'bvn' | 'nin';

class SetSignupIdDto {
  @IsIn(['bvn', 'nin'])
  type!: SignupIdType;
}

// Which ID new customers verify with at sign-up, for when the provider's BVN or
// NIN check is down. Same roles as retrying account creation.
@ApiBearerAuth()
@Controller('settings/signup-id')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(StaffRole.COMPLIANCE, StaffRole.FINANCE)
export class SignupIdController {
  constructor(
    private readonly http: InternalHttp,
    private readonly audit: AuditService,
  ) {}

  @Get()
  get() {
    return this.http.call<{ type: SignupIdType }>(
      'auth',
      'GET',
      '/settings/signup-id',
    );
  }

  @Put()
  @LogFields({ request: ['type'], response: ['type'] })
  @HttpCode(200)
  async set(
    @Body() dto: SetSignupIdDto,
    @CurrentStaff() actor: AuthenticatedStaff,
    @ClientIp() ip: string | null,
  ) {
    const before = await this.get();
    const after = await this.http.call<{ type: SignupIdType }>(
      'auth',
      'PUT',
      '/settings/signup-id',
      { type: dto.type },
    );
    await this.audit.record({
      staffId: actor.staffId,
      staffEmail: actor.email,
      action: 'settings.signup_id_changed',
      resourceType: 'setting',
      resourceId: 'signup_id_type',
      metadata: { before: before.type, after: after.type },
      ip,
    });
    return after;
  }
}
