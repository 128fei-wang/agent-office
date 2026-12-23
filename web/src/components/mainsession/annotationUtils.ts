export type AnnotationStatus = 'open' | 'sent' | 'resolved';

export interface SessionAnnotation {
  id: string;
  file: string;
  line: number;
  lineEnd: number;
  lineContent: string;
  body: string;
  status: AnnotationStatus;
  createdAt: string;
  sentAt: string;
  requestId: string;
}

export interface AnnotationDraftInput {
  file: string;
  line: number;
  lineEnd?: number;
  lineContent?: string;
  body: string;
}

export interface AnnotationCounts {
  total: number;
  open: number;
  sent: number;
  resolved: number;
}

export const MAX_ANNOTATION_BODY = 2000;

const STATUS_LABELS: Record<AnnotationStatus, string> = {
  open: '待发送',
  sent: '已发送',
  resolved: '已解决'
};

function normalizeStatus(status: unknown): AnnotationStatus {
  if (status === 'sent' || status === 'resolved') return status;
  return 'open';
}

export function annotationStatusLabel(status: unknown): string {
  return STATUS_LABELS[normalizeStatus(status)];
}

export function annotationStatusTone(status: unknown): AnnotationStatus {
  return normalizeStatus(status);
}

function compareCreatedAtDesc(left: string, right: string): number {
  const leftValue = typeof left === 'string' ? left : '';
  const rightValue = typeof right === 'string' ? right : '';
  const leftTime = Date.parse(leftValue);
  const rightTime = Date.parse(rightValue);
  if (!Number.isNaN(leftTime) && !Number.isNaN(rightTime) && leftTime !== rightTime) {
    return rightTime - leftTime;
  }
  if (leftValue === rightValue) return 0;
  return leftValue < rightValue ? 1 : -1;
}

export function sortAnnotations(items: SessionAnnotation[]): SessionAnnotation[] {
  const list = Array.isArray(items) ? items : [];
  return [...list].sort((left, right) => {
    const byTime = compareCreatedAtDesc(left.createdAt, right.createdAt);
    if (byTime !== 0) return byTime;
    if (left.id === right.id) return 0;
    return left.id < right.id ? -1 : 1;
  });
}

export function countAnnotations(items: SessionAnnotation[]): AnnotationCounts {
  const counts: AnnotationCounts = { total: 0, open: 0, sent: 0, resolved: 0 };
  if (!Array.isArray(items)) return counts;
  for (const item of items) {
    if (!item) continue;
    counts.total += 1;
    if (item.status === 'open') counts.open += 1;
    else if (item.status === 'sent') counts.sent += 1;
    else if (item.status === 'resolved') counts.resolved += 1;
  }
  return counts;
}

export function validateAnnotationBody(body: unknown): string {
  const text = typeof body === 'string' ? body.trim() : '';
  if (!text) return '批注内容不能为空';
  if (text.length > MAX_ANNOTATION_BODY) {
    return `批注内容不能超过 ${MAX_ANNOTATION_BODY} 个字符`;
  }
  return '';
}

export function formatAnnotationAnchor(anchor: {
  file: string;
  line: number;
  lineEnd?: number;
}): string {
  const lineEnd = anchor.lineEnd;
  if (typeof lineEnd === 'number' && Number.isFinite(lineEnd) && lineEnd > anchor.line) {
    return `${anchor.file}:${anchor.line}-${lineEnd}`;
  }
  return `${anchor.file}:${anchor.line}`;
}

export function buildSendLabel(openCount: number): string {
  const count = Number.isFinite(openCount) && openCount > 0 ? Math.floor(openCount) : 0;
  if (count === 0) return '发送给主 Agent';
  return `发送给主 Agent（${count} 条）`;
}
