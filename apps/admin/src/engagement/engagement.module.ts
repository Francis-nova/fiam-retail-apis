import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EngagementController } from './engagement.controller';
import { ENGAGEMENT_QUEUE, EngagementProcessor } from './engagement.processor';
import { EngagementService } from './engagement.service';
import { EngagementSend } from './entities/engagement-send.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([EngagementSend]),
    BullModule.registerQueue({ name: ENGAGEMENT_QUEUE }),
  ],
  controllers: [EngagementController],
  providers: [EngagementService, EngagementProcessor],
})
export class EngagementModule {}
