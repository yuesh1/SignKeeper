import crypto from 'node:crypto';
import { extractTemplateVariables } from '../services/template-params.js';
import type {
  AuditStatus,
  ConnectionTestResult,
  ProviderCredentials,
  ProviderMetadata,
  RemoteSign,
  RemoteTemplate,
  SendSmsRequest,
  SendSmsResult,
  SmsProvider,
} from './types.js';

const DEFAULT_ENDPOINT = 'https://dysmsapi.aliyuncs.com/';
const API_VERSION = '2017-05-25';
const MAX_PAGE_SIZE = 50;

export interface FetchLike {
  (input: string | URL, init?: RequestInit): Promise<Response>;
}

/**
 * RFC 3986 / Alibaba Cloud POP percent-encoding.
 * Encodes UTF-8 bytes and leaves A-Z a-z 0-9 - _ . ~ unencoded.
 */
export function percentEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/!/g, '%21')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\*/g, '%2A');
}

/**
 * Computes an Alibaba Cloud RPC v1.0 HMAC-SHA1 signature.
 */
export function signAliyunRpcRequest(
  httpMethod: 'GET' | 'POST',
  params: Record<string, string>,
  accessKeySecret: string
): string {
  const sortedKeys = Object.keys(params).sort();
  const canonicalizedQuery = sortedKeys
    .map((key) => `${percentEncode(key)}=${percentEncode(params[key])}`)
    .join('&');

  const stringToSign = `${httpMethod.toUpperCase()}&${percentEncode('/')}&${percentEncode(canonicalizedQuery)}`;
  return crypto
    .createHmac('sha1', `${accessKeySecret}&`)
    .update(stringToSign, 'utf8')
    .digest('base64');
}

function mapAuditStatus(raw?: string): AuditStatus {
  switch (raw) {
    case 'AUDIT_STATE_PASS':
      return 'APPROVED';
    case 'AUDIT_STATE_INIT':
      return 'PENDING';
    case 'AUDIT_STATE_NOT_PASS':
      return 'REJECTED';
    case 'AUDIT_STATE_CANCEL':
    case 'AUDIT_SATE_CANCEL':
      return 'CANCELLED';
    default:
      return 'UNKNOWN';
  }
}

function mapTemplateType(outerType?: number, legacyType?: number): string {
  if (outerType !== undefined && outerType !== null) {
    switch (outerType) {
      case 0:
        return '验证码短信';
      case 1:
        return '通知短信';
      case 2:
        return '推广短信';
      case 3:
        return '国际/港澳台短信';
    }
  }
  switch (legacyType) {
    case 0:
      return '通知短信';
    case 1:
      return '推广短信';
    case 2:
      return '验证码短信';
    case 6:
      return '国际/港澳台短信';
    default:
      return '短信模板';
  }
}

interface AliyunBaseResponse {
  RequestId?: string;
  Code?: string;
  Message?: string;
}

interface QuerySmsSignListResponse extends AliyunBaseResponse {
  TotalCount?: number;
  CurrentPage?: number;
  PageSize?: number;
  SmsSignList?: Array<{
    SignName: string;
    AuditStatus?: string;
    BusinessType?: string;
    CreateDate?: string;
    Reason?: {
      RejectInfo?: string;
      RejectSubInfo?: string;
    };
  }>;
}

interface QuerySmsTemplateListResponse extends AliyunBaseResponse {
  TotalCount?: number;
  CurrentPage?: number;
  PageSize?: number;
  SmsTemplateList?: Array<{
    TemplateCode: string;
    TemplateName?: string;
    TemplateContent?: string;
    OuterTemplateType?: number;
    TemplateType?: number;
    AuditStatus?: string;
    SignatureName?: string;
    CreateDate?: string;
  }>;
}

interface AliyunSendSmsResponse extends AliyunBaseResponse {
  BizId?: string;
}

/**
 * Alibaba Cloud Dysmsapi (2017-05-25) Provider.
 * Zero third-party SDK dependencies — signed natively with node:crypto + fetch.
 */
export class AliyunSmsProvider implements SmsProvider {
  private readonly fetchImpl: FetchLike;

  public readonly meta: ProviderMetadata = {
    id: 'aliyun',
    name: '阿里云短信服务 (Aliyun SMS)',
    description: '完整支持自动拉取全量签名与模板、变量识别、SendSms 保活发送，预防 180 天未活跃冻结。',
    implemented: true,
    freezeWindowDays: 180,
    recommendedCycleDays: 150,
    credentialFields: [
      {
        key: 'accessKeyId',
        label: 'AccessKey ID',
        placeholder: 'LTAI5t...',
        required: true,
      },
      {
        key: 'accessKeySecret',
        label: 'AccessKey Secret',
        placeholder: '建议使用仅授予短信权限的 RAM 子账号 AK',
        secret: true,
        required: true,
      },
      {
        key: 'region',
        label: '地域 (RegionId)',
        placeholder: 'cn-hangzhou',
        required: false,
        defaultValue: 'cn-hangzhou',
      },
    ],
    docsUrl: 'https://help.aliyun.com/zh/sms/developer-reference/api-dysmsapi-2017-05-25-overview',
  };

  constructor(fetchImpl: FetchLike = fetch) {
    this.fetchImpl = fetchImpl;
  }

  private async callApi<T extends AliyunBaseResponse>(
    credentials: ProviderCredentials,
    action: string,
    actionParams: Record<string, string | number | undefined> = {}
  ): Promise<T> {
    const endpoint = credentials.endpoint || DEFAULT_ENDPOINT;
    const regionId = credentials.region || 'cn-hangzhou';
    const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

    const params: Record<string, string> = {
      AccessKeyId: credentials.accessKeyId.trim(),
      Action: action,
      Format: 'JSON',
      RegionId: regionId,
      SignatureMethod: 'HMAC-SHA1',
      SignatureNonce: crypto.randomUUID(),
      SignatureVersion: '1.0',
      Timestamp: timestamp,
      Version: API_VERSION,
    };

    for (const [k, v] of Object.entries(actionParams)) {
      if (v !== undefined && v !== null && String(v) !== '') {
        params[k] = String(v);
      }
    }

    const signature = signAliyunRpcRequest('POST', params, credentials.accessKeySecret.trim());
    params.Signature = signature;

    const body = Object.keys(params)
      .sort()
      .map((k) => `${percentEncode(k)}=${percentEncode(params[k])}`)
      .join('&');

    const response = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        'User-Agent': 'SignKeeper/1.0.0 (+https://github.com/yuesh1/SignKeeper)',
      },
      body,
      signal: AbortSignal.timeout(15_000),
    });

    const text = await response.text();
    let data: T;
    try {
      data = JSON.parse(text) as T;
    } catch {
      throw new Error(`阿里云接口返回了非 JSON 响应 (HTTP ${response.status}): ${text.slice(0, 200)}`);
    }

    return data;
  }

  async testConnection(credentials: ProviderCredentials): Promise<ConnectionTestResult> {
    try {
      const signRes = await this.callApi<QuerySmsSignListResponse>(credentials, 'QuerySmsSignList', {
        PageIndex: 1,
        PageSize: 10,
      });

      if (signRes.Code !== 'OK') {
        return {
          ok: false,
          message: formatAliyunError(signRes.Code, signRes.Message),
        };
      }

      const tplRes = await this.callApi<QuerySmsTemplateListResponse>(credentials, 'QuerySmsTemplateList', {
        PageIndex: 1,
        PageSize: 10,
      });

      return {
        ok: true,
        message: '连接成功，RAM 权限校验通过',
        signCount: signRes.TotalCount ?? signRes.SmsSignList?.length ?? 0,
        templateCount: tplRes.Code === 'OK' ? (tplRes.TotalCount ?? tplRes.SmsTemplateList?.length ?? 0) : undefined,
      };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : '网络请求失败',
      };
    }
  }

  async listSigns(credentials: ProviderCredentials): Promise<RemoteSign[]> {
    const allSigns: RemoteSign[] = [];
    let pageIndex = 1;
    let totalCount = Number.POSITIVE_INFINITY;

    while (allSigns.length < totalCount && pageIndex <= 100) {
      const res = await this.callApi<QuerySmsSignListResponse>(credentials, 'QuerySmsSignList', {
        PageIndex: pageIndex,
        PageSize: MAX_PAGE_SIZE,
      });

      if (res.Code !== 'OK') {
        throw new Error(formatAliyunError(res.Code, res.Message));
      }

      const list = res.SmsSignList ?? [];
      totalCount = res.TotalCount ?? list.length;

      for (const item of list) {
        const rejectReason = [item.Reason?.RejectInfo, item.Reason?.RejectSubInfo]
          .filter((s) => s && s !== '无审核备注')
          .join(' — ');

        allSigns.push({
          signName: item.SignName,
          auditStatus: mapAuditStatus(item.AuditStatus),
          rawStatus: item.AuditStatus || 'UNKNOWN',
          businessType: item.BusinessType || '通用类型',
          createdAt: item.CreateDate,
          rejectReason: rejectReason || undefined,
        });
      }

      if (list.length < MAX_PAGE_SIZE) {
        break;
      }
      pageIndex += 1;
    }

    return allSigns;
  }

  async listTemplates(credentials: ProviderCredentials): Promise<RemoteTemplate[]> {
    const allTemplates: RemoteTemplate[] = [];
    let pageIndex = 1;
    let totalCount = Number.POSITIVE_INFINITY;

    while (allTemplates.length < totalCount && pageIndex <= 100) {
      const res = await this.callApi<QuerySmsTemplateListResponse>(credentials, 'QuerySmsTemplateList', {
        PageIndex: pageIndex,
        PageSize: MAX_PAGE_SIZE,
      });

      if (res.Code !== 'OK') {
        throw new Error(formatAliyunError(res.Code, res.Message));
      }

      const list = res.SmsTemplateList ?? [];
      totalCount = res.TotalCount ?? list.length;

      for (const item of list) {
        const content = item.TemplateContent || '';
        allTemplates.push({
          templateCode: item.TemplateCode,
          templateName: item.TemplateName || item.TemplateCode,
          templateContent: content,
          templateType: mapTemplateType(item.OuterTemplateType, item.TemplateType),
          auditStatus: mapAuditStatus(item.AuditStatus),
          rawStatus: item.AuditStatus || 'UNKNOWN',
          associatedSignName: item.SignatureName || undefined,
          variables: extractTemplateVariables(content),
          createdAt: item.CreateDate,
        });
      }

      if (list.length < MAX_PAGE_SIZE) {
        break;
      }
      pageIndex += 1;
    }

    return allTemplates;
  }

  async sendSms(credentials: ProviderCredentials, request: SendSmsRequest): Promise<SendSmsResult> {
    const started = Date.now();
    try {
      const templateParamJson =
        request.templateParams && Object.keys(request.templateParams).length > 0
          ? JSON.stringify(request.templateParams)
          : undefined;

      const res = await this.callApi<AliyunSendSmsResponse>(credentials, 'SendSms', {
        PhoneNumbers: request.phoneNumber.trim(),
        SignName: request.signName.trim(),
        TemplateCode: request.templateCode.trim(),
        TemplateParam: templateParamJson,
      });

      const durationMs = Date.now() - started;
      const code = res.Code || 'UNKNOWN';
      const success = code === 'OK';

      return {
        success,
        // Only treat accepted SMS submission (Code === OK) as verified keep-alive;
        // carrier delivery failure after API acceptance still counts on Aliyun side.
        countsAsKeepAlive: success,
        code,
        message: success ? '短信发送请求已受理（保活生效）' : formatAliyunError(code, res.Message),
        requestId: res.RequestId,
        bizId: res.BizId,
        durationMs,
      };
    } catch (error) {
      return {
        success: false,
        countsAsKeepAlive: false,
        code: 'NETWORK_ERROR',
        message: error instanceof Error ? error.message : '请求阿里云接口异常',
        durationMs: Date.now() - started,
      };
    }
  }
}

function formatAliyunError(code?: string, message?: string): string {
  const hints: Record<string, string> = {
    InvalidAccessKeyId: 'AccessKey ID 不存在或已被禁用',
    'InvalidAccessKeyId.NotFound': 'AccessKey ID 不存在',
    SignatureDoesNotMatch: 'AccessKey Secret 不正确，请核对密钥',
    Forbidden: 'RAM 子账号缺少短信权限（需授权 dysms:QuerySmsSignList / QuerySmsTemplateList / SendSms）',
    'isv.SMS_SIGNATURE_ILLEGAL': '短信签名不合法或未通过审核',
    'isv.SMS_TEMPLATE_ILLEGAL': '短信模板不合法或未关联该签名',
    'isv.INVALID_PARAMETERS': '模板变量参数格式不符合要求，请检查 TemplateParam',
    'isv.MOBILE_NUMBER_ILLEGAL': '接收手机号格式不正确',
    'isv.BUSINESS_LIMIT_CONTROL': '触发阿里云流控限制（同一手机号发送过于频繁）',
    'isv.AMOUNT_NOT_ENOUGH': '阿里云账户余额不足',
  };

  const hint = code ? hints[code] : undefined;
  if (hint) {
    return `${hint} (${code}${message ? `: ${message}` : ''})`;
  }
  return `${code || 'ERROR'}: ${message || '未知错误'}`;
}
