import {
  copyFor,
  CustomerRow,
  EngagementRule,
  pickNudges,
  SentRow,
  WalletRow,
} from './rules';

const now = new Date('2026-12-26T09:00:00Z');
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);

const customer = (over: Partial<CustomerRow> = {}): CustomerRow => ({
  userId: 'u1',
  lastProgressAt: daysAgo(0),
  lastSeenAt: daysAgo(0),
  ...over,
});
const wallet = (over: Partial<WalletRow> = {}): WalletRow => ({
  userId: 'u1',
  accountReadyAt: daysAgo(0),
  firstDepositAt: null,
  hasSpent: false,
  balance: '0',
  ...over,
});
const pick = (c: CustomerRow, w?: WalletRow, sent: SentRow[] = []) =>
  pickNudges([c], w ? [w] : [], sent, now);

describe('pickNudges', () => {
  it('nudges an unfinished signup after a day, not before', () => {
    expect(pick(customer({ lastProgressAt: daysAgo(0.5) }))).toEqual([]);
    expect(pick(customer({ lastProgressAt: daysAgo(1.2) }))).toMatchObject([
      { rule: EngagementRule.UNFINISHED_SIGNUP, step: 1 },
    ]);
  });

  it('skips customers whose account number never went live', () => {
    expect(pick(customer(), wallet({ accountReadyAt: null }))).toEqual([]);
  });

  it('sends only the furthest step reached, never the skipped ones late', () => {
    const c = customer({ lastSeenAt: daysAgo(8) });
    const w = wallet({ accountReadyAt: daysAgo(8) });
    const [first] = pick(c, w);
    expect(first).toMatchObject({ rule: EngagementRule.NEVER_FUNDED, step: 7 });

    const sent: SentRow[] = [{ ...first, sentAt: daysAgo(4) }];
    expect(pick(c, w, sent)).toEqual([]);
  });

  it('waits at least 3 days between nudges of any kind', () => {
    const c = customer({ lastSeenAt: daysAgo(15) });
    const w = wallet({
      accountReadyAt: daysAgo(40),
      firstDepositAt: daysAgo(39),
      hasSpent: true,
    });
    const other: SentRow = {
      userId: 'u1',
      rule: EngagementRule.FUNDED_NEVER_SENT,
      anchorAt: daysAgo(39),
      step: 3,
      sentAt: daysAgo(2),
    };
    expect(pick(c, w, [other])).toEqual([]);
    expect(pick(c, w, [{ ...other, sentAt: daysAgo(3) }])).toMatchObject([
      { rule: EngagementRule.GONE_QUIET, step: 14 },
    ]);
  });

  it('starts gone-quiet over when they come back and go quiet again', () => {
    const w = wallet({
      accountReadyAt: daysAgo(100),
      firstDepositAt: daysAgo(99),
      hasSpent: true,
    });
    const oldQuiet: SentRow = {
      userId: 'u1',
      rule: EngagementRule.GONE_QUIET,
      anchorAt: daysAgo(80),
      step: 30,
      sentAt: daysAgo(50),
    };
    expect(
      pick(customer({ lastSeenAt: daysAgo(14) }), w, [oldQuiet]),
    ).toMatchObject([{ rule: EngagementRule.GONE_QUIET, step: 14 }]);
  });

  it('nudges funded customers who never sent, and leaves active ones alone', () => {
    const funded = wallet({
      accountReadyAt: daysAgo(10),
      firstDepositAt: daysAgo(3),
    });
    expect(pick(customer(), funded)).toMatchObject([
      { rule: EngagementRule.FUNDED_NEVER_SENT, step: 3 },
    ]);
    expect(pick(customer(), { ...funded, hasSpent: true })).toEqual([]);
  });
});

describe('copyFor', () => {
  it('mentions the balance only when there is one', () => {
    expect(copyFor(EngagementRule.GONE_QUIET, '12500.5').body).toContain(
      '12,500.50',
    );
    expect(copyFor(EngagementRule.GONE_QUIET, '0').body).not.toContain('₦');
  });
});
