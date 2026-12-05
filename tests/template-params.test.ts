import { describe, expect, it } from 'vitest';
import {
  buildAutoTemplateParams,
  extractTemplateVariables,
  renderTemplatePreview,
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
});
