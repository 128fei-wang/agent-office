import { describe, expect, it } from 'vitest';
import {
  RUN_TEMPLATES,
  applyRunTemplate,
  getRunTemplate,
  selectedRunTemplateId
} from './runTemplates';

describe('runTemplates', () => {
  it('提供修 Bug、加功能、补测试与调研四个中文模板', () => {
    expect(RUN_TEMPLATES.map((template) => template.label)).toEqual([
      '修 Bug',
      '加功能',
      '补测试',
      '调研'
    ]);
    expect(new Set(RUN_TEMPLATES.map((template) => template.id)).size).toBe(4);
    RUN_TEMPLATES.forEach((template) => {
      expect(template.description).not.toBe('');
      expect(template.objective).not.toBe('');
    });
  });

  it('应用模板只填入目标，保留仓库、执行方式与高级路由选择', () => {
    const current = {
      objective: '用户写了一半的目标',
      workspaceId: 'ws-2',
      hostId: 'host-office',
      coordinatorAgentId: 'claude',
      workerAgentId: 'codex',
      workerCmd: 'codex exec',
      concurrency: 3,
      permissionMode: 'supervised',
      testCommand: 'pnpm test',
      allowedPathsText: 'src/**',
      providerId: 'openai',
      model: 'gpt-5.2',
      effort: 'high'
    };

    const next = applyRunTemplate(current, 'feature');

    expect(next.objective).toBe(getRunTemplate('feature').objective);
    expect(next).toEqual({ ...current, objective: getRunTemplate('feature').objective });
    expect(next.workspaceId).toBe('ws-2');
    expect(next.providerId).toBe('openai');
    expect(next.model).toBe('gpt-5.2');
    expect(next.effort).toBe('high');
    expect(next.permissionMode).toBe('supervised');
  });

  it('仅当目标与模板示例完全一致时标记为已选', () => {
    RUN_TEMPLATES.forEach((template) => {
      expect(selectedRunTemplateId(template.objective)).toBe(template.id);
    });
    expect(selectedRunTemplateId('')).toBeNull();
    expect(selectedRunTemplateId(`${getRunTemplate('bug').objective} 另外检查日志`)).toBeNull();
  });
});
