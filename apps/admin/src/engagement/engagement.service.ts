import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientProxy } from '@nestjs/microservices';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import {
  NOTIFICATION_REQUESTED_PATTERN,
  NotificationChannel,
  PushTemplate,
  withRequestId,
} from '@app/common';
import { POSTOFFICE_NOTIFICATION_CLIENT } from '../audit/postoffice-client.token';
import { AdminConfig } from '../config/configuration';
import { AUTH_DB, PAYMENT_DB } from '../database/readonly-database.module';
import { EngagementSend } from './entities/engagement-send.entity';
import {
  CustomerRow,
  copyFor,
  Nudge,
  pickNudges,
  SentRow,
  WalletRow,
} from './rules';

interface Contact {
  email: string;
  firstName: string;
}

export interface RunSummary {
  mode: 'off' | 'log' | 'send';
  candidates: number;
  sent: number;
  byRule: Record<string, number>;
}

// shortcut: loads every eligible customer into memory each run; fine for tens
// of thousands, page through by id like CommsProcessor if it gets bigger.
@Injectable()
export class EngagementService {
  private readonly logger = new Logger(EngagementService.name);

  constructor(
    private readonly config: ConfigService<AdminConfig, true>,
    @InjectDataSource(AUTH_DB) private readonly auth: DataSource,
    @InjectDataSource(PAYMENT_DB) private readonly payment: DataSource,
    @InjectRepository(EngagementSend)
    private readonly sends: Repository<EngagementSend>,
    @Inject(POSTOFFICE_NOTIFICATION_CLIENT)
    private readonly client: ClientProxy,
  ) {}

  // Works out today's nudges; sends them only in "send" mode.
  async run(
    mode = this.config.get('engagement', { infer: true }).mode,
  ): Promise<RunSummary> {
    if (mode === 'off') return { mode, candidates: 0, sent: 0, byRule: {} };

    const contacts = new Map<string, Contact>();
    const customers: CustomerRow[] = (
      await this.auth.query<
        Array<{
          id: string;
          email: string;
          first_name: string | null;
          last_progress_at: Date;
          last_seen_at: Date | null;
        }>
      >(
        `SELECT u.id, u.email, u.first_name,
                GREATEST(u.created_at, u.email_verified_at, u.phone_verified_at,
                         u.bvn_verified_at, u.signup_nin_verified_at) AS last_progress_at,
                (SELECT max(s.last_seen_at) FROM sessions s
                  WHERE s.user_id = u.id) AS last_seen_at
           FROM users u
          WHERE u.status = 'ACTIVE'
            AND u.email_verified_at IS NOT NULL
            AND NOT u.engagement_opt_out`,
      )
    ).map((r) => {
      contacts.set(r.id, {
        email: r.email,
        firstName: r.first_name || 'there',
      });
      return {
        userId: r.id,
        lastProgressAt: new Date(r.last_progress_at),
        lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at) : null,
      };
    });

    const wallets: WalletRow[] = (
      await this.payment.query<
        Array<{
          user_id: string;
          account_ready_at: Date | null;
          balance: string;
          first_deposit_at: Date | null;
          has_spent: boolean;
        }>
      >(
        `SELECT w.user_id, w.balance,
                (SELECT min(a.activated_at) FROM addresses a
                  WHERE a.wallet_id = w.id AND a.status = 'ACTIVE')
                  AS account_ready_at,
                (SELECT min(t.created_at) FROM transactions t
                  WHERE t.wallet_id = w.id AND t.status = 'SUCCESSFUL'
                    AND t.kind = 'DEPOSIT') AS first_deposit_at,
                EXISTS (SELECT 1 FROM transactions t
                  WHERE t.wallet_id = w.id AND t.status = 'SUCCESSFUL'
                    AND t.kind IN ('PAYOUT', 'BILL_PAYMENT')) AS has_spent
           FROM wallets w
          WHERE w.currency = 'NGN'`,
      )
    ).map((r) => ({
      userId: r.user_id,
      accountReadyAt: r.account_ready_at ? new Date(r.account_ready_at) : null,
      balance: r.balance,
      firstDepositAt: r.first_deposit_at ? new Date(r.first_deposit_at) : null,
      hasSpent: r.has_spent,
    }));

    const sent: SentRow[] = await this.sends.find();
    const nudges = pickNudges(customers, wallets, sent, new Date());

    const byRule: Record<string, number> = {};
    for (const n of nudges) {
      const key = `${n.rule}/day${n.step}`;
      byRule[key] = (byRule[key] ?? 0) + 1;
    }

    let sentCount = 0;
    if (mode === 'send') {
      const balanceBy = new Map(wallets.map((w) => [w.userId, w.balance]));
      for (const n of nudges) {
        const contact = contacts.get(n.userId);
        if (contact && (await this.send(n, contact, balanceBy.get(n.userId))))
          sentCount++;
      }
    }

    this.logger.log(
      `Engagement (${mode === 'send' ? 'sending' : 'log only'}): ${nudges.length} due, ${sentCount} sent ${JSON.stringify(byRule)}`,
    );
    return { mode, candidates: nudges.length, sent: sentCount, byRule };
  }

  // Records the send first: if the row already exists (a re-run), nothing is
  // published, so a customer never gets the same nudge twice.
  private async send(
    n: Nudge,
    contact: Contact,
    balance: string | undefined,
  ): Promise<boolean> {
    const inserted = await this.sends
      .createQueryBuilder()
      .insert()
      .values({
        userId: n.userId,
        rule: n.rule,
        step: n.step,
        anchorAt: n.anchorAt,
      })
      .orIgnore()
      .returning(['id'])
      .execute();
    const id = (inserted.raw as Array<{ id: string }>)[0]?.id;
    if (!id) return false;

    const copy = copyFor(n.rule, balance);
    const emit = (
      channel: NotificationChannel,
      recipient: string,
      template: string,
      data: Record<string, string>,
    ) =>
      this.client.emit(
        NOTIFICATION_REQUESTED_PATTERN,
        withRequestId({
          messageId: `engagement:${id}:${channel}`,
          channel,
          recipient,
          template,
          data,
          requestedAt: new Date().toISOString(),
        }),
      );

    emit(NotificationChannel.PUSH, n.userId, PushTemplate.BROADCAST, {
      title: copy.title,
      body: copy.body,
      ...(copy.screen && { screen: copy.screen }),
    });
    emit(NotificationChannel.EMAIL, contact.email, 'broadcast', {
      title: copy.title,
      body: `${copy.body}\n\nYou can turn off these reminders in the Fiam app under Settings.`,
      firstName: contact.firstName,
      name: contact.firstName,
    });
    return true;
  }
}
