import { queueAlerts } from './queue-health';
import { withTimeout } from './notification.consumer';

describe('queueAlerts', () => {
  it('is quiet when the queue is small and nothing failed', () => {
    expect(queueAlerts({ ready: 3, dead: 2 }, { ready: 0, dead: 2 })).toEqual(
      [],
    );
  });

  it('alerts on a backlog that is not shrinking', () => {
    expect(
      queueAlerts({ ready: 60, dead: 0 }, { ready: 55, dead: 0 }),
    ).toHaveLength(1);
  });

  it('stays quiet while a backlog drains', () => {
    expect(queueAlerts({ ready: 60, dead: 0 }, { ready: 90, dead: 0 })).toEqual(
      [],
    );
  });

  it('alerts on new dead letters', () => {
    const [alert] = queueAlerts({ ready: 0, dead: 5 }, { ready: 0, dead: 2 });
    expect(alert).toContain('3 new');
  });
});

describe('withTimeout', () => {
  it('returns the result when work finishes in time', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 50)).resolves.toBe('ok');
  });

  it('rejects when work hangs', async () => {
    await expect(withTimeout(new Promise(() => {}), 10)).rejects.toThrow(
      'Timed out after 10ms',
    );
  });
});
