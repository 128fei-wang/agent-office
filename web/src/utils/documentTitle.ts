export const APP_DOCUMENT_TITLE = 'Agent Office';

export interface DocumentTitleInput {
  pendingNeedsYou?: number;
  running?: boolean;
  appTitle?: string;
}

export function formatDocumentTitle(input: DocumentTitleInput): string {
  const base = (input.appTitle || '').trim() || APP_DOCUMENT_TITLE;
  const rawPending = input.pendingNeedsYou;
  const pending =
    typeof rawPending === 'number' && Number.isFinite(rawPending) && rawPending > 0
      ? Math.floor(rawPending)
      : 0;
  const running = input.running === true;

  const parts: string[] = [];
  if (running) parts.push('运行中');
  if (pending > 0) parts.push(`待处理 ${pending}`);
  parts.push(base);
  return parts.join(' · ');
}
