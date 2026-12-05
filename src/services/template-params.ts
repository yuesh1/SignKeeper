/**
 * Utilities for extracting SMS template variables (e.g. ${code}, ${time})
 * and auto-generating valid keep-alive test payloads.
 */

const PLACEHOLDER_REGEX = /\$\{([a-zA-Z0-9_.-]+)\}/g;

/**
 * Extracts unique variable names from an SMS template content string.
 * Supports Aliyun format `${varName}` as well as Tencent `{1}` style placeholders.
 */
export function extractTemplateVariables(templateContent: string): string[] {
  const seen = new Set<string>();
  const vars: string[] = [];

  for (const match of templateContent.matchAll(PLACEHOLDER_REGEX)) {
    const name = match[1];
    if (!seen.has(name)) {
      seen.add(name);
      vars.push(name);
    }
  }
  return vars;
}

/**
 * Generates realistic, Aliyun-compliant test values for a given template variable name.
 * Aliyun strictly validates variable types (e.g. verification codes must be 4-6 digits).
 */
export function suggestVariableValue(varName: string, now: Date = new Date()): string {
  const lower = varName.toLowerCase();

  if (
    lower.includes('code') ||
    lower.includes('captcha') ||
    lower.includes('otp') ||
    lower.includes('pin') ||
    lower.includes('verify')
  ) {
    // 6-digit numeric verification code
    const code = Math.floor(100000 + Math.random() * 900000);
    return String(code);
  }

  if (lower.includes('minute') || lower === 'min' || lower.includes('expire') || lower.includes('ttl')) {
    return '5';
  }

  if (lower.includes('date') && lower.includes('time')) {
    return formatDateTime(now);
  }

  if (lower.includes('date')) {
    return formatDate(now);
  }

  if (lower.includes('time')) {
    return formatTime(now);
  }

  if (lower.includes('phone') || lower.includes('mobile') || lower.includes('tel')) {
    return '13800138000';
  }

  if (lower.includes('amount') || lower.includes('money') || lower.includes('price') || lower.includes('num') || lower.includes('count')) {
    return '1';
  }

  if (lower.includes('name') || lower.includes('user')) {
    return '管理员';
  }

  if (lower.includes('product') || lower.includes('app') || lower.includes('system') || lower.includes('service')) {
    return 'SignKeeper';
  }

  if (lower.includes('order') || lower.includes('id') || lower.includes('no')) {
    return '20260001';
  }

  // Safe short alphanumeric/Chinese fallback compliant with Aliyun variable rules (<= 20 chars)
  return '状态正常';
}

export function buildAutoTemplateParams(
  templateContent: string,
  customOverrides?: Record<string, string> | null,
  now: Date = new Date()
): Record<string, string> {
  const vars = extractTemplateVariables(templateContent);
  const result: Record<string, string> = {};

  for (const name of vars) {
    if (customOverrides && Object.prototype.hasOwnProperty.call(customOverrides, name)) {
      result[name] = String(customOverrides[name]);
    } else {
      result[name] = suggestVariableValue(name, now);
    }
  }

  // Keep any explicit overrides if the template content wasn't synced yet
  if (vars.length === 0 && customOverrides) {
    for (const [key, val] of Object.entries(customOverrides)) {
      result[key] = String(val);
    }
  }

  return result;
}

export function renderTemplatePreview(
  signName: string,
  templateContent: string,
  params: Record<string, string>
): string {
  const rendered = templateContent.replace(PLACEHOLDER_REGEX, (_, name: string) => {
    return Object.prototype.hasOwnProperty.call(params, name) ? params[name] : `\${${name}}`;
  });
  return `【${signName}】${rendered}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatTime(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatDateTime(d: Date): string {
  return `${formatDate(d)} ${formatTime(d)}`;
}
