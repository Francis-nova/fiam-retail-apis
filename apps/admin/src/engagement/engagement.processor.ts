import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import { EngagementService } from './engagement.service';

export const ENGAGEMENT_QUEUE = 'admin-engagement';

// Daily at 10am Lagos: daytime for every customer, so no quiet-hours logic.
// A BullMQ scheduler (not setInterval) so several admin replicas still run
// it once.
@Processor(ENGAGEMENT_QUEUE)
export class EngagementProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly engagement: EngagementService,
    @InjectQueue(ENGAGEMENT_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  async onModuleInit() {
    await this.queue.upsertJobScheduler(
      'engagement-daily',
      { pattern: '0 10 * * *', tz: 'Africa/Lagos' },
      { name: 'run', opts: { attempts: 1, removeOnComplete: 30 } },
    );
  }

  async process(): Promise<void> {
    await this.engagement.run();
  }
}
