// Engagement nudges: which customers get a "come back" email + push today.
// Pure so the rules can be tested without databases; EngagementService feeds
// it rows from auth, payment and the admin database.

export enum EngagementRule {
  UNFINISHED_SIGNUP = 'UNFINISHED_SIGNUP',
  NEVER_FUNDED = 'NEVER_FUNDED',
  FUNDED_NEVER_SENT = 'FUNDED_NEVER_SENT',
  GONE_QUIET = 'GONE_QUIET',
}

const DAY = 86_400_000;
// Never more than one nudge per customer in this window, across all rules.
export const MIN_DAYS_BETWEEN_NUDGES = 3;

// Days after the rule's starting point ("anchor") at which each nudge goes.
// Listed in priority order: one customer gets at most one nudge per run.
const STEPS: Record<EngagementRule, number[]> = {
  [EngagementRule.UNFINISHED_SIGNUP]: [1, 3],
  [EngagementRule.NEVER_FUNDED]: [1, 3, 7],
  [EngagementRule.FUNDED_NEVER_SENT]: [3],
  [EngagementRule.GONE_QUIET]: [14, 30],
};

export interface CustomerRow {
  userId: string;
  // Latest of signup and each verification step: when they last made progress.
  lastProgressAt: Date;
  lastSeenAt: Date | null;
}

export interface WalletRow {
  userId: string;
  // When their account number went live; null if provisioning is stuck.
  accountReadyAt: Date | null;
  firstDepositAt: Date | null;
  hasSpent: boolean;
  balance: string;
}

export interface SentRow {
  userId: string;
  rule: EngagementRule;
  anchorAt: Date;
  step: number;
  sentAt: Date;
}

export interface Nudge {
  userId: string;
  rule: EngagementRule;
  step: number;
  anchorAt: Date;
}

// The rules a customer is in right now and the date each counts from. Without
// a wallet they never finished signup (it's created once BVN and PIN are
// done). A wallet with no live account number is a provisioning problem for
// ops, not something to nudge the customer about.
function stageOf(
  c: CustomerRow,
  w: WalletRow | undefined,
): Array<{ rule: EngagementRule; anchorAt: Date }> {
  if (!w) {
    return [
      { rule: EngagementRule.UNFINISHED_SIGNUP, anchorAt: c.lastProgressAt },
    ];
  }
  if (!w.accountReadyAt) return [];
  const stages: Array<{ rule: EngagementRule; anchorAt: Date }> = [];
  if (!w.firstDepositAt) {
    stages.push({
      rule: EngagementRule.NEVER_FUNDED,
      anchorAt: w.accountReadyAt,
    });
  } else if (!w.hasSpent) {
    stages.push({
      rule: EngagementRule.FUNDED_NEVER_SENT,
      anchorAt: w.firstDepositAt,
    });
  }
  stages.push({
    rule: EngagementRule.GONE_QUIET,
    anchorAt: c.lastSeenAt ?? w.accountReadyAt,
  });
  return stages;
}

export function pickNudges(
  customers: CustomerRow[],
  wallets: WalletRow[],
  sent: SentRow[],
  now: Date,
): Nudge[] {
  const walletBy = new Map(wallets.map((w) => [w.userId, w]));
  const lastSentBy = new Map<string, number>();
  // Highest step already sent for one customer + rule + anchor. A new anchor
  // (e.g. they came back, then went quiet again) starts the steps over.
  const maxStepBy = new Map<string, number>();
  for (const s of sent) {
    lastSentBy.set(
      s.userId,
      Math.max(lastSentBy.get(s.userId) ?? 0, s.sentAt.getTime()),
    );
    const key = `${s.userId}|${s.rule}|${s.anchorAt.getTime()}`;
    maxStepBy.set(key, Math.max(maxStepBy.get(key) ?? 0, s.step));
  }

  const nudges: Nudge[] = [];
  for (const c of customers) {
    const last = lastSentBy.get(c.userId);
    if (last && now.getTime() - last < MIN_DAYS_BETWEEN_NUDGES * DAY) continue;

    for (const { rule, anchorAt } of stageOf(c, walletBy.get(c.userId))) {
      const days = (now.getTime() - anchorAt.getTime()) / DAY;
      // The furthest step reached; earlier ones a customer skipped past
      // (e.g. on the first run) are not sent late.
      const step = STEPS[rule].filter((d) => days >= d).pop();
      if (step === undefined) continue;
      const done =
        maxStepBy.get(`${c.userId}|${rule}|${anchorAt.getTime()}`) ?? 0;
      if (step <= done) continue;
      nudges.push({ userId: c.userId, rule, step, anchorAt });
      break;
    }
  }
  return nudges;
}

export interface NudgeCopy {
  title: string;
  body: string;
  // Signed-in screen the push opens (mobile allowlists these).
  screen?: string;
}

const naira = new Intl.NumberFormat('en-NG', {
  style: 'currency',
  currency: 'NGN',
});

export function copyFor(rule: EngagementRule, balance?: string): NudgeCopy {
  switch (rule) {
    case EngagementRule.UNFINISHED_SIGNUP:
      return {
        title: 'Finish setting up your Fiam account',
        body: "You're a few steps away from your own account number. Open Fiam to pick up where you left off.",
      };
    case EngagementRule.NEVER_FUNDED:
      return {
        title: 'Your account number is ready',
        body: 'Add money to Fiam by bank transfer to your account number. It only takes a few seconds.',
        screen: 'Fund',
      };
    case EngagementRule.FUNDED_NEVER_SENT:
      return {
        title: 'Your money is ready to move',
        body: 'Send money to any Nigerian bank or pay your bills straight from your Fiam balance.',
        screen: 'Transfer',
      };
    case EngagementRule.GONE_QUIET: {
      const amount = Number(balance ?? 0);
      return {
        title: "We've missed you",
        body:
          amount > 0
            ? `You have ${naira.format(amount)} in your Fiam account. Send money or pay bills in a few taps.`
            : 'Send money, pay bills and buy airtime in a few taps with Fiam.',
        screen: 'Home',
      };
    }
  }
}
