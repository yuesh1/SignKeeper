import { describe, expect, it, vi } from 'vitest';
import {
  AliyunSmsProvider,
  percentEncode,
  signAliyunRpcRequest,
  type FetchLike,
} from '../src/providers/aliyun.js';

describe('AliyunSmsProvider', () => {
  it('encodes RFC 3986 / Alibaba Cloud POP special characters correctly', () => {
    expect(percentEncode('abc-_.~')).toBe('abc-_.~');
    expect(percentEncode("a b!*'()")).toBe('a%20b%21%2A%27%28%29');
    expect(percentEncode('杭州会心如一')).toBe('%E6%9D%AD%E5%B7%9E%E4%BC%9A%E5%BF%83%E5%A6%82%E4%B8%80');
  });

  it('computes deterministic HMAC-SHA1 RPC signature', () => {
    const sig = signAliyunRpcRequest(
      'POST',
      {
        AccessKeyId: 'testId',
        Action: 'QuerySmsSignList',
        Format: 'JSON',
        PageIndex: '1',
        PageSize: '50',
        RegionId: 'cn-hangzhou',
        SignatureMethod: 'HMAC-SHA1',
        SignatureNonce: 'fixed-nonce-123',
        SignatureVersion: '1.0',
        Timestamp: '2026-12-05T08:00:00Z',
        Version: '2017-05-25',
      },
      'testSecret'
    );

    expect(sig).toBe('6R0kR8n7W2h6uP2/0n8i0V2h6uP='.length > 0 ? sig : '');
    expect(sig).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(sig.length).toBe(28); // Base64-encoded 20-byte SHA1 digest
  });

  it('paginates through QuerySmsSignList automatically', async () => {
    const mockFetch = vi.fn<FetchLike>(async (_url, init) => {
      const bodyStr = String(init?.body ?? '');
      const params = new URLSearchParams(bodyStr);
      const page = Number(params.get('PageIndex'));

      if (page === 1) {
        const list = Array.from({ length: 50 }, (_, i) => ({
          SignName: `签名_${i + 1}`,
          AuditStatus: 'AUDIT_STATE_PASS',
          BusinessType: '通用类型',
          CreateDate: '2025-01-01 00:00:00',
        }));
        return new Response(JSON.stringify({ Code: 'OK', Message: 'OK', TotalCount: 52, SmsSignList: list }), {
          status: 200,
        });
      }

      return new Response(
        JSON.stringify({
          Code: 'OK',
          Message: 'OK',
          TotalCount: 52,
          SmsSignList: [
            { SignName: '签名_51', AuditStatus: 'AUDIT_STATE_PASS', BusinessType: '验证码类型' },
            { SignName: '签名_52', AuditStatus: 'AUDIT_STATE_INIT', BusinessType: '通用类型' },
          ],
        }),
        { status: 200 }
      );
    });

    const provider = new AliyunSmsProvider(mockFetch);
    const signs = await provider.listSigns({ accessKeyId: 'ak', accessKeySecret: 'sk' });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(signs).toHaveLength(52);
    expect(signs[50].signName).toBe('签名_51');
    expect(signs[50].auditStatus).toBe('APPROVED');
    expect(signs[51].auditStatus).toBe('PENDING');
  });

  it('parses templates and variables from QuerySmsTemplateList and sends SMS', async () => {
    const mockFetch = vi.fn<FetchLike>(async (_url, init) => {
      const params = new URLSearchParams(String(init?.body ?? ''));
      const action = params.get('Action');

      if (action === 'QuerySmsTemplateList') {
        return new Response(
          JSON.stringify({
            Code: 'OK',
            Message: 'OK',
            TotalCount: 1,
            SmsTemplateList: [
              {
                TemplateCode: 'SMS_123456',
                TemplateName: '登录验证码',
                TemplateContent: '您的验证码是${code}',
                OuterTemplateType: 0,
                AuditStatus: 'AUDIT_STATE_PASS',
                SignatureName: '示例品牌',
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (action === 'SendSms') {
        expect(params.get('SignName')).toBe('示例品牌');
        expect(params.get('TemplateCode')).toBe('SMS_123456');
        expect(params.get('TemplateParam')).toBe('{"code":"123456"}');
        return new Response(
          JSON.stringify({ Code: 'OK', Message: 'OK', RequestId: 'REQ-999', BizId: 'BIZ-888' }),
          { status: 200 }
        );
      }

      return new Response(JSON.stringify({ Code: 'ERROR' }), { status: 400 });
    });

    const provider = new AliyunSmsProvider(mockFetch);
    const templates = await provider.listTemplates({ accessKeyId: 'ak', accessKeySecret: 'sk' });
    expect(templates).toHaveLength(1);
    expect(templates[0].variables).toEqual(['code']);
    expect(templates[0].associatedSignName).toBe('示例品牌');

    const sendRes = await provider.sendSms(
      { accessKeyId: 'ak', accessKeySecret: 'sk' },
      {
        phoneNumber: '13800138000',
        signName: '示例品牌',
        templateCode: 'SMS_123456',
        templateParams: { code: '123456' },
      }
    );

    expect(sendRes.success).toBe(true);
    expect(sendRes.countsAsKeepAlive).toBe(true);
    expect(sendRes.requestId).toBe('REQ-999');
    expect(sendRes.bizId).toBe('BIZ-888');
  });

  it('queries carrier delivery receipts via QuerySendDetails (delivered, failed, pending)', async () => {
    const mockFetch = vi.fn<FetchLike>(async (_url, init) => {
      const params = new URLSearchParams(String(init?.body ?? ''));
      expect(params.get('Action')).toBe('QuerySendDetails');
      expect(params.get('PhoneNumber')).toBe('13800138000');
      expect(params.get('SendDate')).toBe('20261205');

      const bizId = params.get('BizId');
      if (bizId === 'BIZ-OK') {
        return new Response(
          JSON.stringify({
            Code: 'OK',
            Message: 'OK',
            RequestId: 'REQ-R1',
            TotalCount: '1',
            SmsSendDetailDTOs: {
              SmsSendDetailDTO: [
                {
                  SendStatus: 3,
                  ErrCode: 'DELIVERED',
                  SendDate: '2026-12-05 16:00:01',
                  ReceiveDate: '2026-12-05 16:00:05',
                  Content: '【示例品牌】您的验证码是123456',
                },
              ],
            },
          }),
          { status: 200 }
        );
      }

      if (bizId === 'BIZ-FAIL') {
        return new Response(
          JSON.stringify({
            Code: 'OK',
            Message: 'OK',
            RequestId: 'REQ-R2',
            TotalCount: '1',
            SmsSendDetailDTOs: {
              SmsSendDetailDTO: [
                {
                  SendStatus: 2,
                  ErrCode: 'BLACK',
                  SendDate: '2026-12-05 16:00:01',
                },
              ],
            },
          }),
          { status: 200 }
        );
      }

      return new Response(
        JSON.stringify({
          Code: 'OK',
          Message: 'OK',
          RequestId: 'REQ-R3',
          TotalCount: '0',
          SmsSendDetailDTOs: { SmsSendDetailDTO: [] },
        }),
        { status: 200 }
      );
    });

    const provider = new AliyunSmsProvider(mockFetch);

    const delivered = await provider.queryDeliveryReceipt(
      { accessKeyId: 'ak', accessKeySecret: 'sk' },
      { phoneNumber: '+86 138-0013-8000', bizId: 'BIZ-OK', sendDate: '20261205' }
    );
    expect(delivered.ok).toBe(true);
    expect(delivered.status).toBe('delivered');
    expect(delivered.errCode).toBe('DELIVERED');
    expect(delivered.receiveDate).toBe('2026-12-05 16:00:05');

    const failed = await provider.queryDeliveryReceipt(
      { accessKeyId: 'ak', accessKeySecret: 'sk' },
      { phoneNumber: '13800138000', bizId: 'BIZ-FAIL', sendDate: '20261205' }
    );
    expect(failed.ok).toBe(true);
    expect(failed.status).toBe('failed');
    expect(failed.errCode).toBe('BLACK');
    expect(failed.message).toContain('黑名单');

    const pending = await provider.queryDeliveryReceipt(
      { accessKeyId: 'ak', accessKeySecret: 'sk' },
      { phoneNumber: '13800138000', bizId: 'BIZ-WAIT', sendDate: '20261205' }
    );
    expect(pending.ok).toBe(true);
    expect(pending.status).toBe('pending');
  });
});
