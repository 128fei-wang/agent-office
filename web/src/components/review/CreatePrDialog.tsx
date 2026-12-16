import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { CreatePrPayload, CreatePrResult } from '../../api/types';
import { Modal } from '../modal/Modal';
import { codeRunErrorMessage, safeHttpUrl } from './codeRunErrors';
import './review.css';

export interface CreatePrDialogProps {
  open: boolean;
  codeRunId: string;
  branch?: string;
  defaultTitle?: string;
  defaultBody?: string;
  onClose: () => void;
  onCreated?: (result: CreatePrResult) => void;
}

const SAFE_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/@{}~^:+-]*$/;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function generatedBody(codeRunId: string, branch: string): string {
  const lines = ['Created from Agent Office Code Workspace.', '', `Run: \`${codeRunId}\``];
  if (branch) lines.push(`Branch: \`${branch}\``);
  return lines.join('\n');
}

export function CreatePrDialog({
  open,
  codeRunId,
  branch = '',
  defaultTitle,
  defaultBody,
  onClose,
  onCreated
}: CreatePrDialogProps) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [base, setBase] = useState('');
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CreatePrResult | null>(null);
  const busyRef = useRef(false);
  const requestTokenRef = useRef(0);
  const titleRef = useRef<HTMLInputElement | null>(null);
  const titleId = 'ao-create-pr-title-label';
  const titleInputId = 'ao-create-pr-title';
  const bodyId = 'ao-create-pr-body';
  const baseId = 'ao-create-pr-base';
  const draftId = 'ao-create-pr-draft';
  const baseHintId = 'ao-create-pr-base-hint';

  useEffect(() => {
    requestTokenRef.current += 1;
    busyRef.current = false;
    setBusy(false);
    setError('');
    setResult(null);
    setTitle(defaultTitle ?? '');
    setBody(defaultBody ?? generatedBody(codeRunId, branch));
    setBase('');
    setDraft(false);

    return () => {
      requestTokenRef.current += 1;
      busyRef.current = false;
    };
  }, [open, codeRunId, branch, defaultTitle, defaultBody]);

  if (!open) return null;

  const resultUrl = result ? safeHttpUrl(result.url || result.run?.prUrl) : '';

  function close(): void {
    if (busyRef.current) return;
    onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busyRef.current || result) return;

    const normalizedTitle = title.trim();
    const normalizedBody = body.trim();
    const normalizedBase = base.trim();

    if (!normalizedTitle) {
      setError('PR 标题不能为空');
      titleRef.current?.focus();
      return;
    }
    if (normalizedTitle.length > 160) {
      setError('PR 标题不能超过 160 个字符');
      titleRef.current?.focus();
      return;
    }
    if (normalizedBody.length > 8000) {
      setError('PR 正文不能超过 8000 个字符');
      return;
    }
    if (normalizedBase && !SAFE_REF_PATTERN.test(normalizedBase)) {
      setError('base 分支名不合法，请填写如 main 的安全分支名');
      return;
    }
    if (!codeRunId) {
      setError('缺少 codeRunId，无法创建 PR');
      return;
    }

    const payload: CreatePrPayload = { title: normalizedTitle };
    if (normalizedBody) payload.body = normalizedBody;
    if (normalizedBase) payload.base = normalizedBase;
    if (draft) payload.draft = true;

    busyRef.current = true;
    setBusy(true);
    setError('');
    const token = requestTokenRef.current;

    try {
      const data = await api.createPr(codeRunId, payload);
      if (token !== requestTokenRef.current) return;
      const payloadRecord = asRecord(data);
      if (payloadRecord.ok === false) {
        const failure = Object.assign(
          new Error(asText(payloadRecord.error) || '服务端未确认 PR 创建成功'),
          { code: asText(payloadRecord.code), status: 409 }
        );
        throw failure;
      }
      const url = asText(payloadRecord.url) || asText(asRecord(payloadRecord.run).prUrl) || '';
      const normalizedResult: CreatePrResult = {
        ...(payloadRecord as Partial<CreatePrResult>),
        ok: true,
        url,
        run:
          payloadRecord.run && typeof payloadRecord.run === 'object'
            ? (payloadRecord.run as CreatePrResult['run'])
            : undefined
      };
      setResult(normalizedResult);
      onCreated?.(normalizedResult);
    } catch (err) {
      if (token !== requestTokenRef.current) return;
      setError(codeRunErrorMessage(err));
    } finally {
      if (token === requestTokenRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  return (
    <Modal
      open
      onClose={close}
      labelledBy={titleId}
      initialFocusRef={titleRef}
      busy={busy}
      overlayClassName="ao-modal-backdrop"
      dialogClassName="ao-pr-modal ao-modal--md"
      overlayTestId="create-pr-backdrop"
      testId="create-pr-modal"
    >
      <header className="ao-pr-modal__head">
        <div>
          <strong id={titleId}>创建 Pull Request</strong>
          <span>通过 GitHub CLI (gh) 创建，提交前可编辑标题与说明</span>
        </div>
        <button
          type="button"
          className="ao-icon-btn"
          aria-label="关闭创建 PR"
          title="关闭创建 PR"
          onClick={close}
          disabled={busy}
        >
          ×
        </button>
      </header>

      <form className="ao-pr-form" noValidate onSubmit={(event) => void submit(event)}>
        <div className="ao-pr-field">
          <label htmlFor={titleInputId}>
            标题 <span aria-hidden="true">*</span>
          </label>
          <input
            ref={titleRef}
            id={titleInputId}
            type="text"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={160}
            required
            disabled={!!result}
            aria-invalid={error.includes('标题') || undefined}
            data-testid="pr-title-input"
          />
          <span className="ao-pr-field__hint">{title.trim().length}/160 字符</span>
        </div>

        <div className="ao-pr-field">
          <label htmlFor={bodyId}>正文</label>
          <textarea
            id={bodyId}
            rows={6}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            maxLength={8000}
            disabled={!!result}
            data-testid="pr-body-input"
          />
        </div>

        <div className="ao-pr-field">
          <label htmlFor={baseId}>base 分支</label>
          <input
            id={baseId}
            type="text"
            value={base}
            onChange={(event) => setBase(event.target.value)}
            placeholder="例如 main"
            maxLength={200}
            spellCheck={false}
            disabled={!!result}
            aria-describedby={baseHintId}
            data-testid="pr-base-input"
          />
          <span id={baseHintId} className="ao-pr-field__hint">
            可留空；仅填写安全的分支名，例如 main 或 release/1.0
          </span>
        </div>

        <label className="ao-checkbox" htmlFor={draftId}>
          <input
            id={draftId}
            type="checkbox"
            checked={draft}
            onChange={(event) => setDraft(event.target.checked)}
            disabled={!!result}
            data-testid="pr-draft-checkbox"
          />
          <span>创建为草稿 PR</span>
        </label>

        {error ? (
          <p className="ao-inline-alert" role="alert" data-testid="pr-error">
            {error}
          </p>
        ) : null}

        {result ? (
          <div className="ao-pr-result" role="status" data-testid="pr-success">
            <strong>{resultUrl ? 'PR 已创建' : 'PR 已创建，请在 GitHub 查看'}</strong>
            {resultUrl ? (
              <a
                href={resultUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={resultUrl}
                data-testid="pr-result-link"
              >
                {resultUrl}
              </a>
            ) : null}
          </div>
        ) : null}

        <footer className="ao-pr-modal__actions">
          <button
            type="button"
            className="ao-btn ao-btn--secondary"
            onClick={close}
            disabled={busy}
            data-testid="pr-cancel"
          >
            {result ? '关闭' : '取消'}
          </button>
          <button
            type="submit"
            className="ao-btn ao-btn--primary"
            disabled={busy || !!result}
            aria-busy={busy || undefined}
            data-testid="pr-submit"
          >
            {result ? '已创建' : busy ? '创建中…' : '创建 PR'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
