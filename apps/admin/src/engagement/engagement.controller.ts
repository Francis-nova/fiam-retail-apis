import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { StaffRole } from '../staff/entities/staff-user.entity';
import { EngagementService } from './engagement.service';

@ApiBearerAuth()
@Controller('engagement')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(StaffRole.SUPER_ADMIN)
export class EngagementController {
  constructor(private readonly engagement: EngagementService) {}

  // Who today's run would nudge, per rule. Never sends.
  @Get('preview')
  preview() {
    return this.engagement.run('log');
  }
}
