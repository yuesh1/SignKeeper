import { describe, expect, it } from 'vitest';
import {
  computeStaggeredNextKeepAliveAt,
  evaluateRateLimit,
  hashPhone,
} from '../src/services/rate-limiter.js';

describe('rate-limiter & staggering', () => {
  it('normalizes Chinese phone formats to identical hashes', () => {
    const h1 = hashPhone('13800138000');
    const h2 = hashPhone('+86 138-0013-8000');
    const h3 = hashPhone('8613800138000');
    const h4 = hashPhone('13900139000');

    expect(h1).toBe(h2);
    expect(h1).toBe(h3);
    expect(h1).not.toBe(h4);
    expect(h1).toHaveLength(16);
  });

  it('enforces daily, hourly, and min-interval thresholds', () => {
    const now = new Date('2026-12-05T12:00:00Z');
    const policy = { maxPerHour: 3, maxPerDay: 8, minIntervalSec: 65 };

    // Allowed when under all limits and outside min interval
    expect(
      evaluateRateLimit(
        { sentInLastHour: 1, sentInLastDay: 2, lastSentAt: '2026-12-05T11:55:00Z' },
        policy,
        now
      ).allowed
    ).toBe(true);

    // Blocked by min interval (sent 20s ago)
    const minIntervalRes = evaluateRateLimit(
      { sentInLastHour: 1, sentInLastDay: 1, lastSentAt: '2026-12-05T11:59:40Z' },
      policy,
      now
    );
    expect(minIntervalRes.allowed).toBe(false);
    if (!minIntervalRes.allowed) {
      expect(minIntervalRes.reason).toBe('min_interval');
      expect(minIntervalRes.waitMs).toBe(45_000);
    }

    // Blocked by hourly limit
    const hourRes = evaluateRateLimit(
      { sentInLastHour: 3, sentInLastDay: 3, lastSentAt: '2026-12-05T11:20:00Z' },
      policy,
      now
    );
    expect(hourRes.allowed).toBe(false);
    if (!hourRes.allowed) {
      expect(hourRes.reason).toBe('hourly_limit');
    }

    // Blocked by daily limit
    const dayRes = evaluateRateLimit(
      { sentInLastHour: 0, sentInLastDay: 8, lastSentAt: '2026-12-05T04:00:00Z' },
      policy,
      now
    );
    expect(dayRes.allowed).toBe(false);
    if (!dayRes.allowed) {
      expect(dayRes.reason).toBe('daily_limit');
    }
  });

  it('staggers next keep-alive dates backward within spread window without ever exceeding cycleDays', () => {
    const base = new Date('2026-12-05T12:00:00Z');
    const cycleDays = 150;
    const spreadDays = 14;
    const maxAllowedMs = base.getTime() + cycleDays * 24 * 60 * 60 * 1000;
    const minExpectedMs = base.getTime() + (cycleDays - spreadDays - 1) * 24 * 60 * 60 * 1000;

    const dates = new Set<string>();
    for (let i = 1; i <= 12; i++) {
      const { nextKeepAliveAt, offsetDays } = computeStaggeredNextKeepAliveAt(
        base,
        cycleDays,
        spreadDays,
        1,
        `测试签名_${i}`
      );
      const nextMs = new Date(nextKeepAliveAt).getTime();
      expect(offsetDays).toBeGreaterThanOrEqual(0);
      expect(offsetDays).toBeLessThanOrEqual(spreadDays);
      expect(nextMs).toBeLessThanOrEqual(maxAllowedMs);
      expect(nextMs).toBeGreaterThanOrEqual(minExpectedMs);
      dates.add(nextKeepAliveAt.slice(0, 10));
    }

    // 12 signs should spread across multiple distinct calendar days
    expect(dates.size).toBeGreaterThanOrEqual(4);
  });
});
