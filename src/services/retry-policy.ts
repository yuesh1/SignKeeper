export type FailureCategory = 'non_retryable' | 'transient';

export interface RetryDecision {
  category: FailureCategory;
  shouldPauseScheduled: boolean;
  retryAfterIso: string | null;
  reason: string;
}

/**
 * Deterministic configuration, parameter, or credential validation errors that
 * will never succeed on automatic retry until the user fixes the sign/account config.
 */
export const NON_RETRYABLE_ERROR_CODES = new Set<string>([
  'isv.TEMPLATE_PARAMS_ILLEGAL',
  'isv.TEMPLATE_MISSING_PARAMETERS',
  'isv.INVALID_PARAMETERS',
  'isv.SMS_TEMPLATE_ILLEGAL',
  'isv.SMS_SIGNATURE_ILLEGAL',
  'isv.SMS_SIGNATURE_SCENE_ILLEGAL',
  'isv.MOBILE_NUMBER_ILLEGAL',
  'isv.PARAM_LENGTH_LIMIT',
  'isv.PARAM_NOT_SUPPORT_URL',
  'isv.BLACK_KEY_CONTROL_LIMIT',
  'InvalidAccessKeyId',
  'InvalidAccessKeyId.NotFound',
  'SignatureDoesNotMatch',
  'Forbidden',
  'PRECONDITION_FAILED',
  'NOT_IMPLEMENTED',
]);

/**
 * Transient/recoverable cloud errors that may succeed later without config edits.
 */
const TRANSIENT_ISV_CODES = new Set<string>([
  'isv.BUSINESS_LIMIT_CONTROL',
  'isv.AMOUNT_NOT_ENOUGH',
  'isv.OUT_OF_SERVICE',
  'isv.SYSTEM_ERROR',
  'isv.DAY_LIMIT_CONTROL',
  'isv.MONTH_LIMIT_CONTROL',
]);

export function classifyFailureCode(code: string): FailureCategory {
  const trimmed = (code || '').trim();
  if (!trimmed) return 'transient';

  if (NON_RETRYABLE_ERROR_CODES.has(trimmed)) {
    return 'non_retryable';
  }

  if (TRANSIENT_ISV_CODES.has(trimmed)) {
    return 'transient';
  }

  // Other Aliyun isv.* validation errors that reject before carrier delivery are treated as non-retryable
  if (trimmed.startsWith('isv.')) {
    return 'non_retryable';
  }

  return 'transient';
}

/**
 * Evaluates circuit-breaker & exponential backoff behavior for a failed keep-alive attempt.
 */
export function evaluateRetryDecision(
  code: string,
  consecutiveFailures: number,
  now: Date = new Date()
): RetryDecision {
  const category = classifyFailureCode(code);

  if (category === 'non_retryable') {
    return {
      category,
      shouldPauseScheduled: true,
      retryAfterIso: null,
      reason: '参数/配置/权限类错误已触发自动熔断，定时任务将停止重试，待修改配置或手动保活后自动恢复',
    };
  }

  // Exponential backoff for transient failures:
  // Balance/quota errors start at 6h; network/rate-limit errors start at 1h -> 6h -> 24h
  const isQuotaOrBalance =
    code === 'isv.AMOUNT_NOT_ENOUGH' ||
    code === 'isv.DAY_LIMIT_CONTROL' ||
    code === 'isv.MONTH_LIMIT_CONTROL' ||
    code === 'isv.OUT_OF_SERVICE';

  let backoffHours: number;
  if (isQuotaOrBalance) {
    backoffHours = consecutiveFailures <= 1 ? 6 : 24;
  } else if (consecutiveFailures <= 1) {
    backoffHours = 1;
  } else if (consecutiveFailures === 2) {
    backoffHours = 6;
  } else {
    backoffHours = 24;
  }

  const retryAfterIso = new Date(now.getTime() + backoffHours * 60 * 60 * 1000).toISOString();
  return {
    category,
    shouldPauseScheduled: false,
    retryAfterIso,
    reason: `瞬时错误退避：将在 ${backoffHours} 小时后由定时任务自动重试`,
  };
}
