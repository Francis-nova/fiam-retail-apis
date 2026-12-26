import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { EngagementRule } from '../rules';

// One nudge sent to one customer. The unique key makes a re-run (or a retry
// after a crash) a no-op instead of a second email.
@Entity('engagement_sends')
@Index(['userId', 'rule', 'anchorAt', 'step'], { unique: true })
export class EngagementSend {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ type: 'varchar', length: 40 })
  rule: EngagementRule;

  @Column({ type: 'int' })
  step: number;

  // The date the rule counts days from (signup progress, wallet creation,
  // first deposit or last app use).
  @Column({ name: 'anchor_at', type: 'timestamptz' })
  anchorAt: Date;

  @CreateDateColumn({ name: 'sent_at', type: 'timestamptz' })
  sentAt: Date;
}
