import crypto from 'node:crypto';

export interface RateLimitPolicy {
  maxPerHour: number;
  maxPerDay: number;
  minIntervalSec: number;
}

export interface PhoneSendUsage {
  sentInLastHour: number;
  sentInLastDay: number;
  lastSentAt: string | null;
}

export type RateLimitDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason: 'hourly_limit' | 'daily_limit' | 'min_interval';
      waitMs: number;
      message: string;
    };

const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

/**
 * Produces a short, non-reversible hash for a normalized phone number
 * so rate-limiting buckets stay accurate across restarts without storing plaintext phones in logs.
 */
export function hashPhone(phone: string): string {
  const normalized = phone.replace(/[\s\-()]/g, '').replace(/^(\+86|0086|86)(?=1\d{10}$)/, '');
  if (!normalized) return '';
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Evaluates whether a send to a given (account, phone) bucket is permitted under
 * Aliyun-safe anti-rate-limit thresholds (default: 1/min, 3/hour, 8/day).
 */
export function evaluateRateLimit(
  usage: PhoneSendUsage,
  policy: RateLimitPolicy,
  now: Date = new Date()
): RateLimitDecision {
  if (policy.maxPerDay > 0 && usage.sentInLastDay >= policy.maxPerDay) {
    return {
      allowed: false,
      reason: 'daily_limit',
      waitMs: MS_PER_DAY,
      message: `防流控延后：该号码 24 小时内已发送 ${usage.sentInLastDay}/${policy.maxPerDay} 条，将自动顺延至明日补发`,
    };
  }

  if (policy.maxPerHour > 0 && usage.sentInLastHour >= policy.maxPerHour) {
    return {
      allowed: false,
      reason: 'hourly_limit',
      waitMs: MS_PER_HOUR,
      message: `防流控延后：该号码 1 小时内已发送 ${usage.sentInLastHour}/${policy.maxPerHour} 条，将在下个整点自动错峰补发`,
    };
  }

  if (policy.minIntervalSec > 0 && usage.lastSentAt) {
    const lastMs = new Date(usage.lastSentAt).getTime();
    if (Number.isFinite(lastMs)) {
      const elapsedMs = now.getTime() - lastMs;
      const minMs = policy.minIntervalSec * 1000;
      if (elapsedMs >= 0 && elapsedMs < minMs) {
        const waitMs = Math.ceil(minMs - elapsedMs);
        const waitSec = Math.ceil(waitMs / 1000);
        return {
          allowed: false,
          reason: 'min_interval',
          waitMs,
          message: `防流控保护：同一号码最小发送间隔 ${policy.minIntervalSec}s（还需约 ${waitSec}s），已自动错峰延后`,
        };
      }
    }
  }

  return { allowed: true };
}

/**
 * Computes a deterministic staggered next keep-alive timestamp.
 *
 * By subtracting a deterministic offset in `[0, effectiveSpread]` days (and up to 11 hours)
 * from `cycleDays`, multiple signatures under the same account naturally spread across different
 * days and hours while NEVER exceeding `cycleDays` or risking the 180-day freeze deadline.
 */
export function computeStaggeredNextKeepAliveAt(
  baseDate: Date,
  cycleDays: number,
  spreadDays: number,
  accountId: number,
  signName: string
): { nextKeepAliveAt: string; offsetDays: number } {
  const safeCycle = Math.max(1, Math.floor(cycleDays));
  const maxAllowedSpread = Math.max(0, Math.min(spreadDays, safeCycle - 1));

  if (maxAllowedSpread <= 0) {
    return {
      nextKeepAliveAt: new Date(baseDate.getTime() + safeCycle * MS_PER_DAY).toISOString(),
      offsetDays: 0,
    };
  }

  const digest = crypto
    .createHash('sha256')
    .update(`${accountId}:${signName}`, 'utf8')
    .digest();

  const dayBucket = digest.readUInt16BE(0) % (maxAllowedSpread + 1);
  // Subtle hour jitter (0..11 hours earlier) only when cycle allows
  const hourJitter = safeCycle > 2 ? digest.readUInt8(2) % 12 : 0;

  const effectiveMs = Math.max(
    MS_PER_HOUR,
    (safeCycle - dayBucket) * MS_PER_DAY - hourJitter * MS_PER_HOUR
  );

  return {
    nextKeepAliveAt: new Date(baseDate.getTime() + effectiveMs).toISOString(),
    offsetDays: dayBucket,
  };
}
