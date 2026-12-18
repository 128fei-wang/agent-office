export type RunTemplateId = 'bug' | 'feature' | 'tests' | 'research';

export interface RunTemplate {
  id: RunTemplateId;
  label: string;
  description: string;
  objective: string;
}

export interface RunTemplateForm {
  objective: string;
}

const BUG_TEMPLATE: RunTemplate = {
  id: 'bug',
  label: '修 Bug',
  description: '定位故障，修复并防回归',
  objective: '修复 [模块/页面] 的 [问题现象]，定位根因并补充回归测试。'
};

const FEATURE_TEMPLATE: RunTemplate = {
  id: 'feature',
  label: '加功能',
  description: '小步实现，补测试交付',
  objective: '为 [模块/页面] 新增 [功能名称]，补齐必要测试并更新相关说明。'
};

const TESTS_TEMPLATE: RunTemplate = {
  id: 'tests',
  label: '补测试',
  description: '覆盖主流程与边界',
  objective: '为 [模块/功能] 补充测试，覆盖主流程、边界情况和失败路径。'
};

const RESEARCH_TEMPLATE: RunTemplate = {
  id: 'research',
  label: '调研',
  description: '比较方案，输出建议',
  objective: '调研 [主题/方案] 的可行性与取舍，对比备选方案并给出推荐结论。'
};

export const RUN_TEMPLATES: readonly RunTemplate[] = [
  BUG_TEMPLATE,
  FEATURE_TEMPLATE,
  TESTS_TEMPLATE,
  RESEARCH_TEMPLATE
];

const RUN_TEMPLATE_BY_ID: Record<RunTemplateId, RunTemplate> = {
  bug: BUG_TEMPLATE,
  feature: FEATURE_TEMPLATE,
  tests: TESTS_TEMPLATE,
  research: RESEARCH_TEMPLATE
};

export function getRunTemplate(id: RunTemplateId): RunTemplate {
  return RUN_TEMPLATE_BY_ID[id];
}

export function applyRunTemplate<T extends RunTemplateForm>(current: T, id: RunTemplateId): T {
  return { ...current, objective: getRunTemplate(id).objective };
}

export function selectedRunTemplateId(objective: string): RunTemplateId | null {
  const template = RUN_TEMPLATES.find((option) => option.objective === objective);
  return template ? template.id : null;
}
