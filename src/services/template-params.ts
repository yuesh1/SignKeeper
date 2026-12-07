/**
 * Utilities for extracting SMS template variables (e.g. ${code}, ${time}),
 * parsing Aliyun variable rule constraints, and auto-generating compliant keep-alive payloads.
 */

const PLACEHOLDER_REGEX = /\$\{([a-zA-Z0-9_.-]+)\}/g;

export interface ParsedParamRuleViolation {
  varName: string;
  invalidValue?: string;
  ruleLabel: string;
}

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
 * Parses Aliyun `isv.TEMPLATE_PARAMS_ILLEGAL` error messages such as:
 *   "模版中的变量status(状态正常)不符合[其他号码]的变量规范!"
 *   "模板中的变量code(abc)不符合[仅数字]的变量规范"
 */
export function parseAliyunParamIllegalError(message: string): ParsedParamRuleViolation | null {
  if (!message) return null;

  const match = message.match(/变量\s*([a-zA-Z0-9_.-]+)\s*(?:\(([^)]*)\))?\s*不符合\s*\[([^\]]+)\]/);
  if (!match) return null;

  return {
    varName: match[1].trim(),
    invalidValue: match[2] !== undefined ? match[2].trim() : undefined,
    ruleLabel: match[3].trim(),
  };
}

/**
 * Generates an Aliyun-compliant value for a declared Aliyun TemplateRule key or Chinese rule label.
 * Covers all official Aliyun SMS variable attribute specifications:
 * https://help.aliyun.com/zh/sms/templaterule-template-variable-parameter-filling-example
 */
export function suggestValueForAliyunRule(
  ruleOrLabel: string,
  varName: string = '',
  now: Date = new Date()
): string | null {
  const raw = (ruleOrLabel || '').trim();
  if (!raw) return null;
  const norm = raw.toLowerCase();
  const varLower = varName.toLowerCase();

  // 1. Numeric-only verification code (4~6 digits)
  if (norm === 'numbercaptcha' || norm.includes('仅数字') || norm.includes('纯数字')) {
    return String(Math.floor(100000 + Math.random() * 900000));
  }

  // 2. Alphanumeric or letters verification code (4~6 chars)
  if (
    norm === 'characterwithnumber2' ||
    norm.includes('数字+字母') ||
    norm.includes('字母+数字') ||
    norm.includes('仅字母')
  ) {
    return 'A8K29B';
  }

  // 3. Other numbers (order no / status code / password): digits & letters <= 35 chars, no Chinese / QQ / WeChat
  if (norm === 'other_number2' || norm === 'other_number' || norm.includes('其他号码')) {
    return '2026';
  }

  // 4. Phone / Landline numbers
  if (norm.includes('手机')) {
    return '13800138000';
  }
  if (norm === 'phone_number2' || norm === 'phone_number' || norm.includes('电话号码') || norm.includes('固话')) {
    return '400-123-1234';
  }

  // 5. Tracking / Logistics number (1~3 letters + 5~16 digits or 8~16 digits)
  if (norm === 'tracking_number' || norm.includes('快递单号') || norm.includes('物流单号')) {
    return 'SF1234567890';
  }

  // 6. Pick-up code (4~8 digits / hyphen / underscore)
  if (norm === 'pick_up_code' || norm.includes('取件码')) {
    return '123456';
  }

  // 7. License plate number
  if (norm === 'license_plate_number' || norm.includes('车牌')) {
    return '浙A88888';
  }

  // 8. Date / Time
  if (norm === 'time' || norm.includes('时间') || norm.includes('日期')) {
    if ((norm.includes('日期') && !norm.includes('时间')) || varLower.includes('date')) {
      return formatDate(now);
    }
    return formatTime(now);
  }

  // 9. Money / Amount / Quantity (digits + optional decimal, no currency unit)
  if (norm === 'money' || norm.includes('金额') || norm.includes('数量')) {
    return '1.00';
  }

  // 10. Link parameter (starts with English letter, alphanumeric, <= 8 chars)
  if (norm === 'link_param' || norm.includes('链接')) {
    return 'ok2026';
  }

  // 11. Email address (7~30 chars)
  if (norm === 'email_address' || norm.includes('邮箱')) {
    return 'ops@example.com';
  }

  // 12. Enterprise / Organization name (Chinese only, no English)
  if (norm === 'unit_name' || norm.includes('企业') || norm.includes('组织')) {
    return '系统服务';
  }

  // 13. Personal name (2~5 simplified Chinese chars) or User nickname (<= 20 chars)
  if (norm === 'name' || norm === 'user_nick' || norm.includes('姓名') || norm.includes('昵称')) {
    return '管理员';
  }

  // 14. Address (<= 30 chars)
  if (norm === 'address' || norm.includes('地址')) {
    return '北京市朝阳区';
  }

  // 15. General "others"
  if (norm === 'others' || norm.includes('其他')) {
    return '系统巡检正常';
  }

  return null;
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

  if (lower.includes('email') || lower.includes('mail')) {
    return 'ops@example.com';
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
  now: Date = new Date(),
  variableRules?: Record<string, string> | null
): Record<string, string> {
  const vars = extractTemplateVariables(templateContent);
  const result: Record<string, string> = {};

  for (const name of vars) {
    if (customOverrides && Object.prototype.hasOwnProperty.call(customOverrides, name)) {
      result[name] = String(customOverrides[name]);
    } else if (variableRules && Object.prototype.hasOwnProperty.call(variableRules, name)) {
      result[name] = suggestValueForAliyunRule(variableRules[name], name, now) ?? suggestVariableValue(name, now);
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
