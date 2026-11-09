import { describe, expect, it } from 'vitest';
import { AUTOSAVE_MIN_INTERVAL_MS, AutosaveScheduler, type AutosaveReason } from './autosave.ts';

function setup(options: { dirty?: boolean; fail?: boolean } = {}) {
  const writes: AutosaveReason[] = [];
  const errors: unknown[] = [];
  const env = { time: 1_000_000, dirty: options.dirty ?? true };
  const scheduler = new AutosaveScheduler({
    write: async (reason) => {
      writes.push(reason);
      if (options.fail) throw new Error('disk full');
    },
    isDirty: () => env.dirty,
    now: () => env.time,
    onError: (e) => errors.push(e),
  });
  const months = async (n: number) => {
    for (let i = 0; i < n; i++) await scheduler.monthPassed();
  };
  return { scheduler, writes, errors, env, months };
}

describe('autosave policy', () => {
  it('writes every 12 game months', async () => {
    const { writes, months, env } = setup();
    await months(11);
    expect(writes).toEqual([]);
    await months(1);
    expect(writes).toEqual(['months']);
    env.time += AUTOSAVE_MIN_INTERVAL_MS;
    await months(12);
    expect(writes).toEqual(['months', 'months']);
  });

  it('never more often than once per 30 s: a due month save waits for the next month after the pause', async () => {
    const { scheduler, writes, months, env } = setup();
    await months(12);
    env.time += 5_000; // fast speed: twelve more months in 5 s
    await months(12);
    expect(writes).toHaveLength(1);
    expect(scheduler.monthsSinceSave).toBe(12);
    expect(await scheduler.hidden()).toBe(false); // hiding the tab is throttled too
    env.time += AUTOSAVE_MIN_INTERVAL_MS;
    await months(1);
    expect(writes).toEqual(['months', 'months']);
    expect(scheduler.monthsSinceSave).toBe(0);
  });

  it('writes when the page is hidden, but only if the game changed', async () => {
    const { scheduler, writes, env } = setup({ dirty: false });
    expect(await scheduler.hidden()).toBe(false);
    env.dirty = true;
    expect(await scheduler.hidden()).toBe(true);
    expect(writes).toEqual(['hidden']);
  });

  it('reset starts the months over; disabled writes nothing; a failed write is reported and retried later', async () => {
    const a = setup();
    await a.months(11);
    a.scheduler.reset();
    await a.months(11);
    expect(a.writes).toEqual([]);

    const b = setup();
    b.scheduler.enabled = false;
    await b.months(24);
    expect(await b.scheduler.hidden()).toBe(false);
    expect(b.writes).toEqual([]);

    const c = setup({ fail: true });
    expect(await c.scheduler.hidden()).toBe(false);
    expect(c.errors).toHaveLength(1);
    c.env.time += AUTOSAVE_MIN_INTERVAL_MS;
    expect(await c.scheduler.hidden()).toBe(false);
    expect(c.writes).toEqual(['hidden', 'hidden']);
  });

  it('one write at a time', async () => {
    let release = (): void => undefined;
    const writes: number[] = [];
    let time = 0;
    const scheduler = new AutosaveScheduler({
      write: () => new Promise<void>((resolve) => {
        writes.push(time);
        release = resolve;
      }),
      isDirty: () => true,
      now: () => time,
    });
    const first = scheduler.hidden();
    time += AUTOSAVE_MIN_INTERVAL_MS * 2;
    expect(await scheduler.hidden()).toBe(false);
    release();
    expect(await first).toBe(true);
    await scheduler.settled();
    expect(writes).toEqual([0]);
  });
});
