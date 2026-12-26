import { Logger } from '@nestjs/common';
import { connect } from 'amqplib';
import { POSTOFFICE_NOTIFICATION_QUEUE, reportIssueToSlack } from '@app/common';

const DEAD_LETTER_EXCHANGE = `${POSTOFFICE_NOTIFICATION_QUEUE}.dlx`;
export const DEAD_LETTER_QUEUE = `${POSTOFFICE_NOTIFICATION_QUEUE}.dead`;

const CHECK_EVERY_MS = 5 * 60_000;
// Ready messages at or above this, and not shrinking since the last check = stuck.
const BACKLOG_ALERT_AT = 50;

const logger = new Logger('NotificationQueueHealth');

// The notification queue dead-letters failed sends to DEAD_LETTER_EXCHANGE, but
// nothing declared that exchange or a queue behind it, so RabbitMQ dropped them.
// Declares both (idempotent). Never blocks startup.
export async function ensureDeadLetterQueue(
  rabbitmqUrl: string,
): Promise<void> {
  try {
    const conn = await connect(rabbitmqUrl);
    try {
      const ch = await conn.createChannel();
      await ch.assertExchange(DEAD_LETTER_EXCHANGE, 'fanout', {
        durable: true,
      });
      await ch.assertQueue(DEAD_LETTER_QUEUE, { durable: true });
      await ch.bindQueue(DEAD_LETTER_QUEUE, DEAD_LETTER_EXCHANGE, '');
    } finally {
      await conn.close();
    }
  } catch (err) {
    logger.error(
      `Could not set up the dead-letter queue: ${(err as Error).message}`,
    );
  }
}

export interface QueueCounts {
  ready: number;
  dead: number;
}

// What to alert on, given this check's counts and the previous check's.
export function queueAlerts(now: QueueCounts, before: QueueCounts): string[] {
  const alerts: string[] = [];
  if (now.ready >= BACKLOG_ALERT_AT && now.ready >= before.ready) {
    alerts.push(
      `Notification queue backing up: ${now.ready} waiting (was ${before.ready})`,
    );
  }
  if (now.dead > before.dead) {
    alerts.push(
      `Failed notifications: ${now.dead - before.dead} new in ${DEAD_LETTER_QUEUE} (${now.dead} total)`,
    );
  }
  return alerts;
}

// Every 5 minutes, posts to Slack if the queue is backing up or sends are failing.
export function startQueueMonitor(rabbitmqUrl: string): void {
  let before: QueueCounts | null = null;
  const timer = setInterval(() => {
    void (async () => {
      let conn: Awaited<ReturnType<typeof connect>> | undefined;
      try {
        conn = await connect(rabbitmqUrl);
        const ch = await conn.createChannel();
        const now = {
          ready: (await ch.checkQueue(POSTOFFICE_NOTIFICATION_QUEUE))
            .messageCount,
          dead: (await ch.checkQueue(DEAD_LETTER_QUEUE)).messageCount,
        };
        // First check only sets the baseline, so a restart doesn't re-alert old failures.
        if (before) {
          for (const title of queueAlerts(now, before)) {
            logger.warn(title);
            reportIssueToSlack(title, { queue: POSTOFFICE_NOTIFICATION_QUEUE });
          }
        }
        before = now;
      } catch (err) {
        logger.warn(`Queue check failed: ${(err as Error).message}`);
      } finally {
        await conn?.close().catch(() => undefined);
      }
    })();
  }, CHECK_EVERY_MS);
  timer.unref();
}
