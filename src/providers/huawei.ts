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
 * Extensible Huawei Cloud MSG-SMS adapter scaffold.
 * Contributions welcome! See CONTRIBUTING.md for implementing Huawei Cloud SMS API.
 */
export class HuaweiSmsProvider implements SmsProvider {
  public readonly meta: ProviderMetadata = {
    id: 'huawei',
    name: '华为云短信 (Huawei Cloud SMS)',
    description: '已预留标准 SmsProvider 接口适配层，欢迎社区提交 PR 扩展。',
    implemented: false,
    freezeWindowDays: 180,
    recommendedCycleDays: 150,
    credentialFields: [
      { key: 'accessKeyId', label: 'APP_Key', placeholder: '华为云短信 APP_Key', required: true },
      { key: 'accessKeySecret', label: 'APP_Secret', placeholder: '华为云短信 APP_Secret', secret: true, required: true },
      { key: 'region', label: '接入地域', placeholder: 'cn-north-4', required: false, defaultValue: 'cn-north-4' },
    ],
    docsUrl: 'https://support.huaweicloud.com/api-msgsms/sms_05_0001.html',
  };

  async testConnection(_credentials: ProviderCredentials): Promise<ConnectionTestResult> {
    return {
      ok: false,
      message: '华为云短信适配器尚未启用，当前为预留扩展接口，欢迎参考 CONTRIBUTING.md 贡献实现。',
    };
  }

  async listSigns(_credentials: ProviderCredentials): Promise<RemoteSign[]> {
    throw new Error('Huawei Cloud SMS provider is not implemented yet. See CONTRIBUTING.md.');
  }

  async listTemplates(_credentials: ProviderCredentials): Promise<RemoteTemplate[]> {
    throw new Error('Huawei Cloud SMS provider is not implemented yet. See CONTRIBUTING.md.');
  }

  async sendSms(_credentials: ProviderCredentials, _request: SendSmsRequest): Promise<SendSmsResult> {
    return {
      success: false,
      countsAsKeepAlive: false,
      code: 'NOT_IMPLEMENTED',
      message: '华为云短信适配器尚未实现，欢迎提交 PR',
      durationMs: 0,
    };
  }
}
