import crypto from 'node:crypto';
import { extractTemplateVariables } from '../services/template-params.js';
import type {
  AuditStatus,
  ConnectionTestResult,
  DeliveryReceiptResult,
  ProviderCredentials,
  ProviderMetadata,
  QueryReceiptRequest,
  RemoteSign,
  RemoteTemplate,
  SendSmsRequest,
  SendSmsResult,
  SignActivityResult,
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
    TemplateRule?: string | Record<string, string>;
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
        const variableRules = parseTemplateRule(item.TemplateRule);
        allTemplates.push({
          templateCode: item.TemplateCode,
          templateName: item.TemplateName || item.TemplateCode,
          templateContent: content,
          templateType: mapTemplateType(item.OuterTemplateType, item.TemplateType),
          auditStatus: mapAuditStatus(item.AuditStatus),
          rawStatus: item.AuditStatus || 'UNKNOWN',
          associatedSignName: item.SignatureName || undefined,
          variables: extractTemplateVariables(content),
          variableRules,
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
        message: success ? '短信发送请求已受理（等待运营商回执）' : formatAliyunError(code, res.Message),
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

  async queryDeliveryReceipt(
    credentials: ProviderCredentials,
    request: QueryReceiptRequest
  ): Promise<DeliveryReceiptResult> {
    try {
      const normalizedPhone = request.phoneNumber
        .trim()
        .replace(/[\s\-()]/g, '')
        .replace(/^(\+86|0086|86)(?=1\d{10}$)/, '');

      const res = await this.callApi<QuerySendDetailsResponse>(credentials, 'QuerySendDetails', {
        PhoneNumber: normalizedPhone,
        BizId: request.bizId.trim(),
        SendDate: request.sendDate.trim(),
        PageSize: 10,
        CurrentPage: 1,
      });

      if (res.Code !== 'OK') {
        return {
          ok: false,
          status: 'unknown',
          errCode: res.Code || 'ERROR',
          message: formatAliyunError(res.Code, res.Message),
          requestId: res.RequestId,
        };
      }

      const items = res.SmsSendDetailDTOs?.SmsSendDetailDTO ?? [];
      if (items.length === 0) {
        return {
          ok: true,
          status: 'pending',
          errCode: 'PENDING',
          message: '阿里云暂未同步该条回执记录，请数秒后刷新',
          requestId: res.RequestId,
        };
      }

      const detail = items[0];
      if (detail.SendStatus === 3) {
        return {
          ok: true,
          status: 'delivered',
          errCode: detail.ErrCode || 'DELIVERED',
          message: `已成功送达手机 (${detail.ErrCode || 'DELIVERED'})`,
          sendDate: detail.SendDate,
          receiveDate: detail.ReceiveDate,
          content: detail.Content,
          requestId: res.RequestId,
        };
      }

      if (detail.SendStatus === 2) {
        return {
          ok: true,
          status: 'failed',
          errCode: detail.ErrCode || 'DELIVERY_FAILED',
          message: formatCarrierReceiptError(detail.ErrCode),
          sendDate: detail.SendDate,
          receiveDate: detail.ReceiveDate,
          content: detail.Content,
          requestId: res.RequestId,
        };
      }

      return {
        ok: true,
        status: 'pending',
        errCode: detail.ErrCode || 'WAITING_RECEIPT',
        message: '等待运营商返回送达回执',
        sendDate: detail.SendDate,
        receiveDate: detail.ReceiveDate,
        content: detail.Content,
        requestId: res.RequestId,
      };
    } catch (error) {
      return {
        ok: false,
        status: 'unknown',
        errCode: 'NETWORK_ERROR',
        message: error instanceof Error ? error.message : '查询回执接口异常',
      };
    }
  }

  /**
   * Queries Aliyun QuerySendStatistics over the recent lookback window (default 90 days)
   * for a specific SignName so actively-used business signs automatically refresh their
   * activity timestamp without wasting unnecessary keep-alive SMS.
   */
  async querySignRecentActivity(
    credentials: ProviderCredentials,
    signName: string,
    lookbackDays = 90
  ): Promise<SignActivityResult> {
    try {
      const now = new Date();
      const safeDays = Math.min(Math.max(1, lookbackDays), 180);
      const start = new Date(now.getTime() - safeDays * 24 * 60 * 60 * 1000);
      const startDate = formatCstYmd(start);
      const endDate = formatCstYmd(now);

      let pageIndex = 1;
      let totalSize = Number.POSITIVE_INFINITY;
      let fetched = 0;
      let latestYmd = '';
      let totalSentCount = 0;

      while (fetched < totalSize && pageIndex <= 4) {
        const res = await this.callApi<QuerySendStatisticsResponse>(credentials, 'QuerySendStatistics', {
          IsGlobe: 1,
          StartDate: startDate,
          EndDate: endDate,
          PageIndex: pageIndex,
          PageSize: MAX_PAGE_SIZE,
          SignName: signName.trim(),
        });

        if (res.Code !== 'OK') {
          const denied = res.Code === 'Forbidden' || (res.Code ?? '').includes('Unauthorized');
          return {
            ok: false,
            totalSentCount: 0,
            permissionDenied: denied,
            message: formatAliyunError(res.Code, res.Message),
          };
        }

        const list = res.Data?.TargetList ?? [];
        totalSize = res.Data?.TotalSize ?? list.length;
        fetched += list.length;

        for (const item of list) {
          const dayCount =
            Number(item.TotalCount || 0) +
            Number(item.RespondedSuccessCount || 0) +
            Number(item.RespondedFailCount || 0) +
            Number(item.NoRespondedCount || 0);
          if (dayCount > 0 && item.SendDate && /^\d{8}$/.test(item.SendDate)) {
            totalSentCount += Number(item.TotalCount || 0) || dayCount;
            if (item.SendDate > latestYmd) {
              latestYmd = item.SendDate;
            }
          }
        }

        if (list.length < MAX_PAGE_SIZE) {
          break;
        }
        pageIndex += 1;
      }

      if (!latestYmd) {
        return { ok: true, totalSentCount: 0 };
      }

      const yyyy = latestYmd.slice(0, 4);
      const mm = latestYmd.slice(4, 6);
      const dd = latestYmd.slice(6, 8);
      // 12:00:00 CST = 04:00:00 UTC
      const lastSendAt = `${yyyy}-${mm}-${dd}T04:00:00.000Z`;
      const label = `${yyyy}-${mm}-${dd}`;

      return {
        ok: true,
        lastSendAt,
        lastSendDateLabel: label,
        totalSentCount,
        message: `检测到近 ${safeDays} 天云端已有业务发送 ${totalSentCount} 条（最近日期 ${label}），已自动刷新活跃度`,
      };
    } catch (error) {
      return {
        ok: false,
        totalSentCount: 0,
        message: error instanceof Error ? error.message : '查询发送统计异常',
      };
    }
  }
}

function formatCstYmd(date: Date): string {
  const cst = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const y = cst.getUTCFullYear();
  const m = String(cst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(cst.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

interface QuerySendStatisticsResponse extends AliyunBaseResponse {
  Data?: {
    TotalSize?: number;
    TargetList?: Array<{
      SendDate?: string;
      TotalCount?: number;
      RespondedSuccessCount?: number;
      RespondedFailCount?: number;
      NoRespondedCount?: number;
    }>;
  };
}

interface QuerySendDetailsResponse extends AliyunBaseResponse {
  TotalCount?: string | number;
  SmsSendDetailDTOs?: {
    SmsSendDetailDTO?: Array<{
      ErrCode?: string;
      TemplateCode?: string;
      OutId?: string;
      ReceiveDate?: string;
      SendDate?: string;
      PhoneNum?: string;
      Content?: string;
      SendStatus?: number;
    }>;
  };
}

function formatCarrierReceiptError(errCode?: string): string {
  const hints: Record<string, string> = {
    BLACK: '运营商回执失败：接收手机号在运营商黑名单/退订列表中',
    MOBILE_IN_BLACK: '运营商回执失败：手机号在短信黑名单中',
    MOBILE_NOT_ON_SERVICE: '运营商回执失败：手机号停机、空号或不在服务区',
    INVALID_NUMBER: '运营商回执失败：手机号码无效',
    CONTENT_KEYWORD: '运营商回执失败：短信内容触发敏感词拦截',
    SP_UNKNOWN_ERROR: '运营商网关返回未知错误',
    USER_REJECT: '运营商回执失败：用户侧拒收短信',
    SIGN_NAME_NOT_MATCH: '运营商回执失败：签名与报备或模板不匹配',
    SMS_SIGNATURE_SCENE_ILLEGAL: '运营商回执失败：签名场景类型与模板不匹配',
    PARAM_LENGTH_LIMIT: '运营商回执失败：模板变量长度超限',
    TEMPLATE_MISSING_PARAMETERS: '运营商回执失败：缺少模板变量参数',
    BUSINESS_LIMIT_CONTROL: '运营商回执失败：触发流控限制',
  };

  if (errCode && hints[errCode]) {
    return `${hints[errCode]} (${errCode})`;
  }
  return `运营商投递失败 (${errCode || 'UNKNOWN'})`;
}

function formatAliyunError(code?: string, message?: string): string {
  const hints: Record<string, string> = {
    InvalidAccessKeyId: 'AccessKey ID 不存在或已被禁用',
    'InvalidAccessKeyId.NotFound': 'AccessKey ID 不存在',
    SignatureDoesNotMatch: 'AccessKey Secret 不正确，请核对密钥',
    Forbidden: 'RAM 子账号缺少短信权限（需授权 dysms:QuerySmsSignList / QuerySmsTemplateList / SendSms / QuerySendDetails / QuerySendStatistics）',
    'isv.SMS_SIGNATURE_ILLEGAL': '短信签名不合法或未通过审核',
    'isv.SMS_SIGNATURE_SCENE_ILLEGAL': '签名场景类型与模板类型不匹配，请在签名「配置」中切换对应类型模板',
    'isv.SMS_TEMPLATE_ILLEGAL': '短信模板不合法或未关联该签名',
    'isv.TEMPLATE_PARAMS_ILLEGAL': '模板变量值不符合阿里云变量属性规范，请在签名「配置」中自定义合规的模板变量 JSON 或更换模板',
    'isv.TEMPLATE_MISSING_PARAMETERS': '缺少模板变量参数，请在签名「配置」中补全模板变量 JSON',
    'isv.PARAM_LENGTH_LIMIT': '模板变量长度超限，请在签名「配置」中缩短变量值',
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

function parseTemplateRule(raw?: string | Record<string, string>): Record<string, string> | undefined {
  if (!raw) return undefined;
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return undefined;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim()) {
      out[k] = v.trim();
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

