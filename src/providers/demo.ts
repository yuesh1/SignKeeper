import crypto from 'node:crypto';
import { extractTemplateVariables } from '../services/template-params.js';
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
 * Built-in Demo Sandbox provider.
 * Lets open-source visitors and developers explore the full SignKeeper workflow
 * (auto-sync signs & templates, 180-day countdown bars, one-click keep-alive,
 * and audit logs) without needing real cloud AccessKeys or spending SMS credits.
 */
export class DemoSmsProvider implements SmsProvider {
  public readonly meta: ProviderMetadata = {
    id: 'demo',
    name: '演示沙盒环境 (Demo Sandbox)',
    description: '内置本地模拟云短信账号，零费用体验自动同步签名、模板变量填充与保活调度全流程。',
    implemented: true,
    freezeWindowDays: 180,
    recommendedCycleDays: 150,
    credentialFields: [
      { key: 'accessKeyId', label: 'Demo AccessKey ID', placeholder: 'DEMO_AK_001', required: true, defaultValue: 'DEMO_AK_PROD_01' },
      { key: 'accessKeySecret', label: 'Demo Secret', placeholder: 'demo-secret', secret: true, required: true, defaultValue: 'demo-secret-key' },
      { key: 'region', label: '地域', placeholder: 'cn-hangzhou', required: false, defaultValue: 'cn-hangzhou' },
    ],
    docsUrl: 'https://github.com/yuesh1/SignKeeper',
  };

  async testConnection(_credentials: ProviderCredentials): Promise<ConnectionTestResult> {
    return {
      ok: true,
      message: '演示沙盒连接正常（不会产生真实短信费用）',
      signCount: 4,
      templateCount: 3,
    };
  }

  async listSigns(credentials: ProviderCredentials): Promise<RemoteSign[]> {
    const isSecondary = credentials.accessKeyId.includes('02') || credentials.accessKeyId.toLowerCase().includes('sub');
    if (isSecondary) {
      return [
        {
          signName: '云帆开发者社区',
          auditStatus: 'APPROVED',
          rawStatus: 'AUDIT_STATE_PASS',
          businessType: '验证码类型',
          createdAt: '2024-09-12 10:15:00',
        },
        {
          signName: '极光通知助手',
          auditStatus: 'APPROVED',
          rawStatus: 'AUDIT_STATE_PASS',
          businessType: '通用类型',
          createdAt: '2025-01-20 16:40:00',
        },
      ];
    }

    return [
      {
        signName: '示例科技主品牌',
        auditStatus: 'APPROVED',
        rawStatus: 'AUDIT_STATE_PASS',
        businessType: '通用类型',
        createdAt: '2023-05-18 09:30:00',
      },
      {
        signName: '示例科技验证码',
        auditStatus: 'APPROVED',
        rawStatus: 'AUDIT_STATE_PASS',
        businessType: '验证码类型',
        createdAt: '2023-11-04 14:22:10',
      },
      {
        signName: '星辰云运维平台',
        auditStatus: 'APPROVED',
        rawStatus: 'AUDIT_STATE_PASS',
        businessType: '通用类型',
        createdAt: '2024-03-29 11:05:42',
      },
      {
        signName: '待审核新业务签名',
        auditStatus: 'PENDING',
        rawStatus: 'AUDIT_STATE_INIT',
        businessType: '通用类型',
        createdAt: '2026-11-28 18:10:00',
      },
    ];
  }

  async listTemplates(_credentials: ProviderCredentials): Promise<RemoteTemplate[]> {
    const templates = [
      {
        templateCode: 'SMS_DEMO_10001',
        templateName: '通用登录验证码',
        templateContent: '您的验证码为：${code}，${minute}分钟内有效，请勿泄露给他人。',
        templateType: '验证码短信',
        auditStatus: 'APPROVED' as const,
        rawStatus: 'AUDIT_STATE_PASS',
        associatedSignName: '示例科技验证码',
        createdAt: '2023-11-04 14:30:00',
      },
      {
        templateCode: 'SMS_DEMO_10002',
        templateName: '系统健康巡检通知',
        templateContent: '尊敬的${name}，系统 ${product} 于 ${time} 完成例行状态巡检。',
        templateType: '通知短信',
        auditStatus: 'APPROVED' as const,
        rawStatus: 'AUDIT_STATE_PASS',
        associatedSignName: '示例科技主品牌',
        createdAt: '2024-01-15 10:00:00',
      },
      {
        templateCode: 'SMS_DEMO_10003',
        templateName: '通用安全提醒',
        templateContent: '您的账号安全状态正常，当前操作码：${code}。',
        templateType: '通知短信',
        auditStatus: 'APPROVED' as const,
        rawStatus: 'AUDIT_STATE_PASS',
        associatedSignName: undefined,
        createdAt: '2024-04-02 09:00:00',
      },
    ];

    return templates.map((t) => ({
      ...t,
      variables: extractTemplateVariables(t.templateContent),
    }));
  }

  async sendSms(_credentials: ProviderCredentials, request: SendSmsRequest): Promise<SendSmsResult> {
    const started = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 120));
    const requestId = `DEMO-${crypto.randomUUID().toUpperCase()}`;
    const bizId = `${Date.now()}001^0`;

    return {
      success: true,
      countsAsKeepAlive: true,
      code: 'OK',
      message: `[演示模式] 已模拟向 ${request.phoneNumber} 发送签名【${request.signName}】保活短信`,
      requestId,
      bizId,
      durationMs: Date.now() - started,
      simulated: true,
    };
  }

  async queryDeliveryReceipt(
    _credentials: ProviderCredentials,
    request: { phoneNumber: string; bizId: string; sendDate: string }
  ) {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    return {
      ok: true,
      status: 'delivered' as const,
      errCode: 'DELIVERED',
      message: '[演示模式] 运营商回执：已成功送达手机 (DELIVERED)',
      sendDate: dateStr,
      receiveDate: dateStr,
      requestId: `DEMO-RCPT-${request.bizId.slice(-6)}`,
    };
  }

  async querySignRecentActivity(
    _credentials: ProviderCredentials,
    signName: string
  ) {
    // Simulate active production traffic for one demo sign so users can see automatic activity detection
    if (signName === '示例科技验证码') {
      const yesterday = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      const label = yesterday.toISOString().slice(0, 10);
      return {
        ok: true,
        lastSendAt: yesterday.toISOString(),
        lastSendDateLabel: label,
        totalSentCount: 128,
        message: `[演示模式] 检测到近 90 天云端业务发送 128 条（最近日期 ${label}）`,
      };
    }
    return {
      ok: true,
      totalSentCount: 0,
    };
  }
}
