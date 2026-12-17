import { describe, expect, it } from 'vitest';
import {
  issuesErrorText,
  normalizedBaseBranch,
  normalizedRepo,
  validateBaseBranchInput,
  validateRepoInput
} from './issuesUtils';

describe('issuesUtils', () => {
  it('validates and normalizes repository input', () => {
    expect(validateRepoInput('')).toContain('请输入仓库');
    expect(validateRepoInput('acme')).toContain('owner/repo');
    expect(validateRepoInput('https://github.com/acme/demo')).toContain('owner/repo');
    expect(validateRepoInput('../secret')).toContain('owner/repo');
    expect(validateRepoInput('acme/demo/extra')).toContain('owner/repo');
    expect(validateRepoInput('Acme/Demo')).toBe('');
    expect(normalizedRepo('  Acme/Demo  ')).toBe('acme/demo');
  });

  it('validates base branch with dev fallback', () => {
    expect(validateBaseBranchInput('')).toBe('');
    expect(normalizedBaseBranch('')).toBe('dev');
    expect(validateBaseBranchInput('release/1.78')).toBe('');
    expect(validateBaseBranchInput('../main')).toContain('基础分支名');
    expect(validateBaseBranchInput('feature//x')).toContain('基础分支名');
    expect(validateBaseBranchInput('HEAD')).toContain('基础分支名');
    expect(validateBaseBranchInput('-main')).toContain('基础分支名');
  });

  it('maps auth, permission, not-found, limit, and rate-limit errors to Chinese', () => {
    expect(
      issuesErrorText({
        code: 'github_unauthorized',
        status: 401,
        payload: { error: 'github_unauthorized (401)：GitHub unauthorized' }
      })
    ).toContain('认证失败');
    expect(
      issuesErrorText({
        code: 'github_forbidden',
        status: 403,
        payload: { error: 'github_forbidden (403)：forbidden' }
      })
    ).toContain('token');
    expect(
      issuesErrorText({
        code: 'github_not_found',
        status: 404,
        payload: { error: 'github_not_found (404)：not found' }
      })
    ).toContain('未找到');
    expect(
      issuesErrorText({
        code: 'github_rate_limited',
        status: 429,
        payload: { error: 'rate limit', retryAfter: 45 }
      })
    ).toContain('45 秒');
    expect(
      issuesErrorText({
        code: 'github_rate_limited',
        status: 429,
        payload: {}
      })
    ).toContain('频率受限');
  });

  it('uses backend detail as fallback without duplicating code prefix', () => {
    expect(
      issuesErrorText({
        code: 'custom_failure',
        status: 502,
        payload: { error: '上游响应异常，请稍后重试。' }
      })
    ).toBe('上游响应异常，请稍后重试。');
    expect(issuesErrorText(new Error('未知错误'))).toBe('未知错误');
    expect(issuesErrorText(null)).toContain('请求失败');
  });
});
