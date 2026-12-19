import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Modal } from '../modal/Modal';
import type { PermissionRule } from './permissionPanelsUtils';
import {
  formatPermissionTime,
  groupRulesByScope,
  normalizePermissionRules,
  permissionActionLabel,
  permissionRiskLabel,
  permissionScopeLabel
} from './permissionPanelsUtils';
import './permissionPanels.css';

interface PermissionPolicyApi {
  listPermissionRules(params: { sessionId?: string; workspaceId?: string }): Promise<unknown>;
  revokePermissionRule(ruleId: string): Promise<unknown>;
}

const permissionPolicyApi = api as unknown as PermissionPolicyApi;

export interface PermissionPolicyModalProps {
  open: boolean;
  onClose: () => void;
  sessionId?: string;
  workspaceId?: string;
}

function isFailedResponse(value: unknown): boolean {
  return Boolean(value) && typeof value === 'object' && (value as { ok?: unknown }).ok === false;
}

export function PermissionPolicyModal({
  open,
  onClose,
  sessionId,
  workspaceId
}: PermissionPolicyModalProps): JSX.Element | null {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const sessionIdRef = useRef(sessionId);
  const workspaceIdRef = useRef(workspaceId);
  const loadSequenceRef = useRef(0);
  const scopeGenerationRef = useRef(0);
  const busyRuleIdsRef = useRef<Set<string>>(new Set<string>());

  const [rules, setRules] = useState<PermissionRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [revokingIds, setRevokingIds] = useState<Set<string>>(() => new Set<string>());
  const [revokeErrors, setRevokeErrors] = useState<Record<string, string>>({});

  openRef.current = open;
  sessionIdRef.current = sessionId;
  workspaceIdRef.current = workspaceId;

  const isLiveLoad = useCallback(
    (token: number, targetSessionId?: string, targetWorkspaceId?: string): boolean => {
      return (
        mountedRef.current &&
        openRef.current &&
        sessionIdRef.current === targetSessionId &&
        workspaceIdRef.current === targetWorkspaceId &&
        loadSequenceRef.current === token
      );
    },
    []
  );

  const isScopeCurrent = useCallback(
    (token: number, targetSessionId?: string, targetWorkspaceId?: string): boolean => {
      return (
        mountedRef.current &&
        openRef.current &&
        sessionIdRef.current === targetSessionId &&
        workspaceIdRef.current === targetWorkspaceId &&
        scopeGenerationRef.current === token
      );
    },
    []
  );

  const loadRules = useCallback(
    async (targetSessionId?: string, targetWorkspaceId?: string): Promise<void> => {
      const token = ++loadSequenceRef.current;
      setLoading(true);
      setLoadError('');

      try {
        const response = await permissionPolicyApi.listPermissionRules({
          sessionId: targetSessionId,
          workspaceId: targetWorkspaceId
        });
        if (!isLiveLoad(token, targetSessionId, targetWorkspaceId)) return;
        if (isFailedResponse(response)) throw new Error('permission rules failed');
        setRules(normalizePermissionRules(response));
      } catch {
        if (!isLiveLoad(token, targetSessionId, targetWorkspaceId)) return;
        setRules([]);
        setLoadError('权限规则加载失败，请重试');
      } finally {
        if (isLiveLoad(token, targetSessionId, targetWorkspaceId)) setLoading(false);
      }
    },
    [isLiveLoad]
  );

  useEffect(() => {
    mountedRef.current = true;
    const busyRuleIds = busyRuleIdsRef.current;
    return () => {
      mountedRef.current = false;
      loadSequenceRef.current += 1;
      scopeGenerationRef.current += 1;
      busyRuleIds.clear();
    };
  }, []);

  useEffect(() => {
    if (!open) return;

    loadSequenceRef.current += 1;
    scopeGenerationRef.current += 1;
    busyRuleIdsRef.current.clear();
    setRules([]);
    setLoading(true);
    setLoadError('');
    setNotice('');
    setRevokingIds(new Set<string>());
    setRevokeErrors({});
    void loadRules(sessionId, workspaceId);

    const busyRuleIds = busyRuleIdsRef.current;
    return () => {
      loadSequenceRef.current += 1;
      scopeGenerationRef.current += 1;
      busyRuleIds.clear();
    };
  }, [loadRules, open, sessionId, workspaceId]);

  const groups = useMemo(() => groupRulesByScope(rules), [rules]);

  function handleClose(): void {
    loadSequenceRef.current += 1;
    scopeGenerationRef.current += 1;
    busyRuleIdsRef.current.clear();
    onClose();
  }

  async function handleRevoke(ruleId: string): Promise<void> {
    if (!ruleId || busyRuleIdsRef.current.has(ruleId)) return;

    const targetSessionId = sessionId;
    const targetWorkspaceId = workspaceId;
    const token = scopeGenerationRef.current;
    busyRuleIdsRef.current.add(ruleId);

    setRevokingIds((current) => {
      const next = new Set(current);
      next.add(ruleId);
      return next;
    });
    setRevokeErrors((current) => {
      if (!(ruleId in current)) return current;
      const next = { ...current };
      delete next[ruleId];
      return next;
    });
    setNotice('');

    try {
      const response = await permissionPolicyApi.revokePermissionRule(ruleId);
      if (!isScopeCurrent(token, targetSessionId, targetWorkspaceId)) return;
      if (isFailedResponse(response)) throw new Error('permission rule revoke failed');

      setRules((current) => current.filter((rule) => rule.id !== ruleId));
      setRevokeErrors((current) => {
        if (!(ruleId in current)) return current;
        const next = { ...current };
        delete next[ruleId];
        return next;
      });
      setNotice('规则已撤销，之后不会再自动放行该资源。');
    } catch {
      if (!isScopeCurrent(token, targetSessionId, targetWorkspaceId)) return;
      setRevokeErrors((current) => ({
        ...current,
        [ruleId]: '撤销失败，请重试'
      }));
    } finally {
      if (isScopeCurrent(token, targetSessionId, targetWorkspaceId)) {
        busyRuleIdsRef.current.delete(ruleId);
        setRevokingIds((current) => {
          const next = new Set(current);
          next.delete(ruleId);
          return next;
        });
      }
    }
  }

  if (!open) return null;

  const hasRules = rules.length > 0;
  const busy = loading || revokingIds.size > 0;

  return (
    <Modal
      open
      onClose={handleClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={closeButtonRef}
      ariaBusy={busy}
      dialogClassName="ao-modal--lg ao-permission-policy-dialog"
      testId="permission-policy-modal"
    >
      <div className="ao-permission-panel">
        <header className="ao-permission-header">
          <div className="ao-permission-header__copy">
            <span className="ao-permission-eyebrow">权限策略</span>
            <h2 id={titleId}>自动放行规则</h2>
            <p id={descriptionId}>自动放行的规则会在这里生效，可随时撤销</p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="ao-permission-button is-quiet"
            aria-label="关闭权限规则面板"
            title="关闭权限规则面板"
            data-testid="permission-policy-close"
            onClick={handleClose}
          >
            关闭
          </button>
        </header>

        <div className="ao-permission-body">
          {notice ? (
            <div
              className="ao-permission-notice"
              role="status"
              data-testid="permission-policy-notice"
            >
              {notice}
            </div>
          ) : null}

          {loading ? (
            <div
              className="ao-permission-loading"
              role="status"
              aria-busy="true"
              data-testid="permission-policy-loading"
            >
              <span className="ao-permission-spinner" aria-hidden="true" />
              <span>正在加载权限规则…</span>
            </div>
          ) : null}

          {!loading && loadError ? (
            <div className="ao-permission-state" role="alert" data-testid="permission-policy-error">
              <div>
                <strong>权限规则加载失败</strong>
                <p>{loadError}</p>
                <button
                  type="button"
                  className="ao-permission-button is-primary"
                  aria-busy={loading || undefined}
                  data-testid="permission-policy-retry"
                  onClick={() => void loadRules(sessionId, workspaceId)}
                >
                  重试
                </button>
              </div>
            </div>
          ) : null}

          {!loading && !loadError && !hasRules ? (
            <div
              className="ao-permission-state"
              role="status"
              data-testid="permission-policy-empty"
            >
              <div>
                <strong>暂无权限规则</strong>
                <p>批准并选择作用域后，自动放行规则会显示在这里。</p>
              </div>
            </div>
          ) : null}

          {!loading && !loadError && hasRules ? (
            <div className="ao-permission-rule-groups" data-testid="permission-policy-list">
              {groups.map((group) => (
                <section
                  key={group.scope}
                  className="ao-permission-rule-group"
                  aria-labelledby={`${baseId}-group-${group.scope}`}
                >
                  <header className="ao-permission-rule-group__head">
                    <h3 id={`${baseId}-group-${group.scope}`}>{group.label}</h3>
                    <span className="ao-permission-count">{group.rules.length} 条</span>
                  </header>
                  <ul className="ao-permission-rule-list">
                    {group.rules.map((rule) => {
                      const revoking = revokingIds.has(rule.id);
                      const revokeError = revokeErrors[rule.id];
                      return (
                        <li
                          key={rule.id}
                          className="ao-permission-rule"
                          data-testid={`permission-rule-${rule.id}`}
                          data-action={rule.action || 'unknown'}
                          data-risk={rule.risk || 'unknown'}
                        >
                          <div className="ao-permission-rule__body">
                            <div className="ao-permission-rule__head">
                              <code className="ao-permission-tool">{rule.toolKey}</code>
                              <span
                                className="ao-permission-badge"
                                data-action={rule.action || 'unknown'}
                              >
                                {permissionActionLabel(rule.action)}
                              </span>
                              <span
                                className="ao-permission-badge"
                                data-risk={rule.risk || 'unknown'}
                              >
                                {permissionRiskLabel(rule.risk)}
                              </span>
                            </div>
                            <p className="ao-permission-rule__resource">{rule.resourceLabel}</p>
                            <dl className="ao-permission-rule__meta">
                              <div>
                                <dt>作用域</dt>
                                <dd>{permissionScopeLabel(rule.scope)}</dd>
                              </div>
                              <div>
                                <dt>创建时间</dt>
                                <dd>
                                  <time dateTime={rule.createdAt || undefined}>
                                    {formatPermissionTime(rule.createdAt)}
                                  </time>
                                </dd>
                              </div>
                            </dl>
                            {revokeError ? (
                              <p
                                className="ao-permission-rule-error"
                                role="alert"
                                data-testid={`permission-rule-revoke-error-${rule.id}`}
                              >
                                {revokeError}
                              </p>
                            ) : null}
                          </div>
                          <button
                            type="button"
                            className="ao-permission-button is-danger"
                            disabled={revoking}
                            aria-busy={revoking || undefined}
                            aria-label={`撤销 ${rule.toolKey} 规则`}
                            data-testid={`permission-rule-revoke-${rule.id}`}
                            onClick={() => void handleRevoke(rule.id)}
                          >
                            {revoking ? (
                              <span className="ao-permission-spinner" aria-hidden="true" />
                            ) : null}
                            <span>{revoking ? '撤销中…' : '撤销'}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
