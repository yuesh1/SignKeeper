import type {
  ConnectionTestResult,
  ProviderCredentials,
  ProviderMetadata,
  RemoteSign,
  RemoteTemplate,
  SendSmsRequest,
  SendSmsResult,
  SmsProvider,
} from './types.js';

/**
 * Extensible Tencent Cloud SMS adapter scaffold.
 * Contributions welcome! See CONTRIBUTING.md for implementing:
 * - DescribeSmsSignList (sms.tencentcloudapi.com, Version 2021-01-11)
 * - DescribeSmsTemplateList
 * - SendSms (TC3-HMAC-SHA256)
 */
export class TencentSmsProvider implements SmsProvider {
  public readonly meta: ProviderMetadata = {
    id: 'tencent',
    name: '腾讯云短信 (Tencent Cloud SMS)',
    description: '已预留标准 SmsProvider 接口适配层（TC3-HMAC-SHA256），欢迎社区提交 PR 扩展。',
    implemented: false,
    freezeWindowDays: 180,
    recommendedCycleDays: 150,
    credentialFields: [
      { key: 'accessKeyId', label: 'SecretId', placeholder: 'AKID...', required: true },
      { key: 'accessKeySecret', label: 'SecretKey', placeholder: '腾讯云 SecretKey', secret: true, required: true },
      { key: 'region', label: '地域 (Region)', placeholder: 'ap-guangzhou', required: false, defaultValue: 'ap-guangzhou' },
    ],
    docsUrl: 'https://cloud.tencent.com/document/product/382/52077',
  };

  async testConnection(_credentials: ProviderCredentials): Promise<ConnectionTestResult> {
    return {
      ok: false,
      message: '腾讯云短信适配器尚未启用，当前为预留扩展接口，欢迎参考 CONTRIBUTING.md 贡献实现。',
    };
  }

  async listSigns(_credentials: ProviderCredentials): Promise<RemoteSign[]> {
    throw new Error('Tencent Cloud SMS provider is not implemented yet. See CONTRIBUTING.md.');
  }

  async listTemplates(_credentials: ProviderCredentials): Promise<RemoteTemplate[]> {
    throw new Error('Tencent Cloud SMS provider is not implemented yet. See CONTRIBUTING.md.');
  }

  async sendSms(_credentials: ProviderCredentials, _request: SendSmsRequest): Promise<SendSmsResult> {
    return {
      success: false,
      countsAsKeepAlive: false,
      code: 'NOT_IMPLEMENTED',
      message: '腾讯云短信适配器尚未实现，欢迎提交 PR',
      durationMs: 0,
    };
  }
}
