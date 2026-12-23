import { describe, expect, it } from 'vitest';
import {
  MAX_ANNOTATION_BODY,
  annotationStatusLabel,
  annotationStatusTone,
  buildSendLabel,
  countAnnotations,
  formatAnnotationAnchor,
  sortAnnotations,
  validateAnnotationBody,
  type SessionAnnotation
} from './annotationUtils';

function makeAnnotation(overrides: Partial<SessionAnnotation> = {}): SessionAnnotation {
  return {
    id: 'ann-1',
    file: 'src/app.ts',
    line: 10,
    lineEnd: 10,
    lineContent: '10 | const value = 1;',
    body: '这里需要处理空值',
    status: 'open',
    createdAt: '2026-12-19T09:00:00Z',
    sentAt: '',
    requestId: '',
    ...overrides
  };
}

describe('annotationStatusLabel', () => {
  it('把三种状态映射为中文标签', () => {
    expect(annotationStatusLabel('open')).toBe('待发送');
    expect(annotationStatusLabel('sent')).toBe('已发送');
    expect(annotationStatusLabel('resolved')).toBe('已解决');
  });

  it('未知状态回退为待发送', () => {
    expect(annotationStatusLabel('unknown' as never)).toBe('待发送');
  });
});

describe('annotationStatusTone', () => {
  it('返回对应的 class 后缀', () => {
    expect(annotationStatusTone('open')).toBe('open');
    expect(annotationStatusTone('sent')).toBe('sent');
    expect(annotationStatusTone('resolved')).toBe('resolved');
    expect(annotationStatusTone('other' as never)).toBe('open');
  });
});

describe('sortAnnotations', () => {
  it('按 createdAt 倒序排列且不修改原数组', () => {
    const items = [
      makeAnnotation({ id: 'old', createdAt: '2026-12-19T08:00:00Z' }),
      makeAnnotation({ id: 'newest', createdAt: '2026-12-19T10:00:00Z' }),
      makeAnnotation({ id: 'middle', createdAt: '2026-12-19T09:00:00Z' })
    ];
    const snapshot = items.map((item) => item.id);

    const sorted = sortAnnotations(items);

    expect(sorted.map((item) => item.id)).toEqual(['newest', 'middle', 'old']);
    expect(items.map((item) => item.id)).toEqual(snapshot);
  });

  it('同一时刻按 id 升序稳定排列', () => {
    const sameTime = '2026-12-19T09:00:00Z';
    const items = [
      makeAnnotation({ id: 'ann-c', createdAt: sameTime }),
      makeAnnotation({ id: 'ann-a', createdAt: sameTime }),
      makeAnnotation({ id: 'ann-b', createdAt: sameTime })
    ];

    expect(sortAnnotations(items).map((item) => item.id)).toEqual(['ann-a', 'ann-b', 'ann-c']);
  });

  it('空数组返回空数组', () => {
    expect(sortAnnotations([])).toEqual([]);
  });
});

describe('countAnnotations', () => {
  it('统计总数与各状态数量', () => {
    const items = [
      makeAnnotation({ id: '1', status: 'open' }),
      makeAnnotation({ id: '2', status: 'open' }),
      makeAnnotation({ id: '3', status: 'sent' }),
      makeAnnotation({ id: '4', status: 'resolved' })
    ];

    expect(countAnnotations(items)).toEqual({ total: 4, open: 2, sent: 1, resolved: 1 });
  });

  it('空数组返回全 0', () => {
    expect(countAnnotations([])).toEqual({ total: 0, open: 0, sent: 0, resolved: 0 });
  });
});

describe('validateAnnotationBody', () => {
  it('空串与仅空白返回中文错误', () => {
    expect(validateAnnotationBody('')).toBe('批注内容不能为空');
    expect(validateAnnotationBody('   \n\t  ')).toBe('批注内容不能为空');
    expect(validateAnnotationBody(undefined)).toBe('批注内容不能为空');
  });

  it('合法正文返回空串', () => {
    expect(validateAnnotationBody('调整一下边界条件')).toBe('');
    expect(validateAnnotationBody('  a  ')).toBe('');
  });

  it('2000 字通过、2001 字返回超长错误', () => {
    expect(MAX_ANNOTATION_BODY).toBe(2000);
    expect(validateAnnotationBody('a'.repeat(2000))).toBe('');
    expect(validateAnnotationBody('a'.repeat(2001))).toBe('批注内容不能超过 2000 个字符');
    expect(validateAnnotationBody(`  ${'a'.repeat(2000)}  `)).toBe('');
  });
});

describe('formatAnnotationAnchor', () => {
  it('单行显示 file:line', () => {
    expect(formatAnnotationAnchor({ file: 'src/app.ts', line: 10, lineEnd: 10 })).toBe(
      'src/app.ts:10'
    );
    expect(formatAnnotationAnchor({ file: 'src/app.ts', line: 10 })).toBe('src/app.ts:10');
  });

  it('多行显示 file:line-lineEnd', () => {
    expect(formatAnnotationAnchor({ file: 'src/app.ts', line: 10, lineEnd: 14 })).toBe(
      'src/app.ts:10-14'
    );
  });

  it('lineEnd 小于 line 时退回单行', () => {
    expect(formatAnnotationAnchor({ file: 'src/app.ts', line: 10, lineEnd: 8 })).toBe(
      'src/app.ts:10'
    );
  });
});

describe('buildSendLabel', () => {
  it('open 为 0 时不带数量', () => {
    expect(buildSendLabel(0)).toBe('发送给主 Agent');
    expect(buildSendLabel(-1)).toBe('发送给主 Agent');
  });

  it('open 大于 0 时显示数量', () => {
    expect(buildSendLabel(1)).toBe('发送给主 Agent（1 条）');
    expect(buildSendLabel(3)).toBe('发送给主 Agent（3 条）');
  });
});
