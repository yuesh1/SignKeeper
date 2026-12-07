import { describe, expect, it } from 'vitest';
import {
  buildAutoTemplateParams,
  extractTemplateVariables,
  parseAliyunParamIllegalError,
  renderTemplatePreview,
  suggestValueForAliyunRule,
} from '../src/services/template-params.js';

describe('template variable extraction & generation', () => {
  it('extracts unique placeholders in order', () => {
    const vars = extractTemplateVariables(
      '您的验证码为：${code}，${minute}分钟内有效，请勿泄露${code}。'
    );
    expect(vars).toEqual(['code', 'minute']);
  });

  it('generates valid values and respects custom overrides', () => {
    const fixedDate = new Date('2026-12-05T10:15:00Z');
    const params = buildAutoTemplateParams(
      '尊敬的${name}，您的验证码为${code}，有效期${minute}分钟',
      { name: '张三' },
      fixedDate
    );

    expect(params.name).toBe('张三');
    expect(params.code).toMatch(/^\d{6}$/);
    expect(params.minute).toBe('5');
  });

  it('renders readable SMS preview with sign prefix', () => {
    const preview = renderTemplatePreview(
      '杭州示例科技',
      '验证码：${code}，${minute}分钟内有效。',
      { code: '888666', minute: '5' }
    );
    expect(preview).toBe('【杭州示例科技】验证码：888666，5分钟内有效。');
  });

  it('parses Aliyun TEMPLATE_PARAMS_ILLEGAL variable violation messages', () => {
    const parsed = parseAliyunParamIllegalError(
      '模板变量值不符合阿里云变量属性规范 (isv.TEMPLATE_PARAMS_ILLEGAL: 模版中的变量status(状态正常)不符合[其他号码]的变量规范!)'
    );
    expect(parsed).toEqual({
      varName: 'status',
      invalidValue: '状态正常',
      ruleLabel: '其他号码',
    });

    expect(parseAliyunParamIllegalError('无变量信息的普通报错')).toBeNull();
  });

  it('suggests Aliyun-compliant values for declared TemplateRule types and respects override priority', () => {
    const fixedDate = new Date('2026-12-07T08:30:00Z');
    expect(suggestValueForAliyunRule('其他号码', 'status', fixedDate)).toBe('2026');
    expect(suggestValueForAliyunRule('other_number2', 'status', fixedDate)).toBe('2026');
    expect(suggestValueForAliyunRule('仅数字', 'code', fixedDate)).toMatch(/^\d{6}$/);
    expect(suggestValueForAliyunRule('characterWithNumber2', 'code', fixedDate)).toMatch(/^[A-Za-z0-9]{4,6}$/);
    expect(suggestValueForAliyunRule('电话号码', 'tel', fixedDate)).toBe('400-123-1234');
    expect(suggestValueForAliyunRule('金额', 'fee', fixedDate)).toBe('1.00');
    expect(suggestValueForAliyunRule('快递单号', 'exp', fixedDate)).toBe('SF1234567890');
    expect(suggestValueForAliyunRule('链接参数', 'url', fixedDate)).toBe('ok2026');
    expect(suggestValueForAliyunRule('邮箱地址', 'mail', fixedDate)).toBe('ops@example.com');
    expect(suggestValueForAliyunRule('企业/组织名称', 'org', fixedDate)).toBe('系统服务');

    const params = buildAutoTemplateParams(
      '任务${status}，金额${fee}，状态${custom}',
      { custom: '手动值' },
      fixedDate,
      { status: '其他号码', fee: 'money', custom: '其他号码' }
    );
    expect(params).toEqual({
      status: '2026',
      fee: '1.00',
      custom: '手动值',
    });
  });
});
