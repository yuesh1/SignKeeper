import { describe, expect, it } from 'vitest';
import { buildWebhookRequest } from '../src/services/notifier.js';

describe('WebhookNotifier request formatting', () => {
  const samplePayload = {
    event: 'success' as const,
    title: '签名保活成功：【测试签名】',
    summary: '短信发送请求已受理',
    details: [
      { label: '云账号', value: '主账号' },
      { label: '响应码', value: 'OK' },
    ],
    timestamp: '2026-12-05T10:00:00.000Z',
  };

  it('appends timestamp & HMAC-SHA256 sign query params for signed DingTalk webhooks', () => {
    const req = buildWebhookRequest(
      {
        type: 'dingtalk',
        url: 'https://oapi.dingtalk.com/robot/send?access_token=abc',
        secret: 'SEC_test_secret',
      },
      samplePayload,
      1764928800000
    );

    expect(req.url).toContain('&timestamp=1764928800000&sign=');
    expect(req.body.msgtype).toBe('markdown');
  });

  it('formats interactive card for Feishu and markdown for WeCom', () => {
    const feishu = buildWebhookRequest(
      { type: 'feishu', url: 'https://open.feishu.cn/open-apis/bot/v2/hook/xyz', secret: null },
      samplePayload
    );
    expect(feishu.body.msg_type).toBe('interactive');

    const wecom = buildWebhookRequest(
      { type: 'wecom', url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=123', secret: null },
      samplePayload
    );
    expect(wecom.body.msgtype).toBe('markdown');
  });
});
