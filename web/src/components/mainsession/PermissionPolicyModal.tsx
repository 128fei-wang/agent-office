import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import type {
  AgentPermissionForecast,
  AgentPermissionSettings,
  AgentPermissionSettingsBody,
  AgentTrustReceipt
} from '../../api/types';
import { Modal } from '../modal/Modal';
import type { PermissionRule } from './permissionPanelsUtils';
import {
  EMPTY_PERMISSION_SETTINGS,
  formatPermissionTime,
  formatTrustCountdown,
  groupRulesByScope,
  mergePermissionSettings,
  normalizePermissionForecast,
  normalizePermissionRules,
  permissionActionLabel,
  permissionForecastConfidenceLabel,
  permissionForecastSummary,
  permissionForecastToolLabel,
  permissionRiskLabel,
  permissionScopeLabel,
  permissionTrustReceiptText,
  permissionTrustTtlMinutes,
  toAgentPermissionSettings,
  type MergePermissionSettingsOptions,
  type PermissionSettingsState,
  type PermissionTrustTtl
} from './permissionPanelsUtils';
import './permissionPanels.css';

interface PermissionPolicyApi {
  listPermissionRules(params: { sessionId?: string; workspaceId?: string }): Promise<unknown>;
  revokePermissionRule(ruleId: string): Promise<unknown>;
  getPermissionSettings?(): Promise<unknown>;
  setPermissionSettings?(body: AgentPermissionSettingsBody): Promise<unknown>;
  getPermissionForecast?(params?: { sessionId?: string; windowDays?: number }): Promise<unknown>;
}

const permissionPolicyApi = api as unknown as PermissionPolicyApi;

export interface PermissionPolicyModalProps {
  open: boolean;
  onClose: () => void;
  sessionId?: string;
  workspaceId?: string;
  autoAllowAll?: boolean;
  autoAllowHighRisk?: boolean;
  trustUntil?: string | null;
  trustRemainingSeconds?: number | null;
  lastReceipt?: AgentTrustReceipt | null;
  trustExpired?: boolean;
  onAutoAllowAllChange?: (value: boolean) => void;
  onSettingsChange?: (settings: AgentPermissionSettings) => void;
}

function isFailedResponse(value: unknown): boolean {
  return Boolean(value) && typeof value === 'object' && (value as { ok?: unknown }).ok === false;
}

function extractSettingsObject(value: unknown): unknown {
  if (!value || typeof value !== 'object') return undefined;
  return (value as { settings?: unknown }).settings;
}

function extractForecastValue(value: unknown): unknown {
  if (!value || typeof value !== 'object') return undefined;
  return (value as { forecast?: unknown }).forecast;
}

function extractReceiptValue(value: unknown): unknown {
  if (!value || typeof value !== 'object') return undefined;
  return (value as { receipt?: unknown }).receipt;
}

export function PermissionPolicyModal({
  open,
  onClose,
  sessionId,
  workspaceId,
  autoAllowAll: autoAllowAllProp,
  autoAllowHighRisk: autoAllowHighRiskProp,
  trustUntil: trustUntilProp,
  trustRemainingSeconds: trustRemainingSecondsProp,
  lastReceipt: lastReceiptProp,
  trustExpired: trustExpiredProp,
  onAutoAllowAllChange,
  onSettingsChange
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
  const settingsSequenceRef = useRef(0);
  const forecastSequenceRef = useRef(0);
  const autoToggleInFlightRef = useRef(false);
  const autoAllowAllPropRef = useRef(autoAllowAllProp);
  const autoAllowHighRiskPropRef = useRef(autoAllowHighRiskProp);
  const trustUntilPropRef = useRef(trustUntilProp);
  const trustRemainingSecondsPropRef = useRef(trustRemainingSecondsProp);
  const lastReceiptPropRef = useRef(lastReceiptProp);
  const trustExpiredPropRef = useRef(trustExpiredProp);
  const onAutoAllowAllChangeRef = useRef(onAutoAllowAllChange);
  const onSettingsChangeRef = useRef(onSettingsChange);
  const busyRuleIdsRef = useRef<Set<string>>(new Set<string>());
  const expiryHandledRef = useRef('');

  const [rules, setRules] = useState<PermissionRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [revokingIds, setRevokingIds] = useState<Set<string>>(() => new Set<string>());
  const [revokeErrors, setRevokeErrors] = useState<Record<string, string>>({});
  const [autoAllowAll, setAutoAllowAll] = useState(autoAllowAllProp === true);
  const [autoAllowHighRisk, setAutoAllowHighRisk] = useState(autoAllowHighRiskProp !== false);
  const [trustUntil, setTrustUntil] = useState<string | null>(trustUntilProp ?? null);
  const [trustRemainingSeconds, setTrustRemainingSeconds] = useState<number | null>(
    trustRemainingSecondsProp ?? null
  );
  const [trustExpired, setTrustExpired] = useState(trustExpiredProp === true);
  const [lastReceipt, setLastReceipt] = useState<AgentTrustReceipt | null>(lastReceiptProp ?? null);
  const [ttlChoice, setTtlChoice] = useState<PermissionTrustTtl>(0);
  const [forecast, setForecast] = useState<AgentPermissionForecast | null>(null);
  const [clockTick, setClockTick] = useState(() => Date.now());
  const [autoLoading, setAutoLoading] = useState(false);
  const [autoSaving, setAutoSaving] = useState(false);
  const [autoError, setAutoError] = useState('');
  const settingsStateRef = useRef<PermissionSettingsState>({ ...EMPTY_PERMISSION_SETTINGS });

  openRef.current = open;
  sessionIdRef.current = sessionId;
  workspaceIdRef.current = workspaceId;
  autoAllowAllPropRef.current = autoAllowAllProp;
  autoAllowHighRiskPropRef.current = autoAllowHighRiskProp;
  trustUntilPropRef.current = trustUntilProp;
  trustRemainingSecondsPropRef.current = trustRemainingSecondsProp;
  lastReceiptPropRef.current = lastReceiptProp;
  trustExpiredPropRef.current = trustExpiredProp;
  onAutoAllowAllChangeRef.current = onAutoAllowAllChange;
  onSettingsChangeRef.current = onSettingsChange;
  settingsStateRef.current = {
    autoAllowAll,
    autoAllowHighRisk,
    trustUntil,
    trustRemainingSeconds,
    trustExpired,
    lastReceipt
  };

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

  const commitSettings = useCallback(
    (next: PermissionSettingsState, options: { ttlChoice?: PermissionTrustTtl } = {}): void => {
      settingsStateRef.current = next;
      setAutoAllowAll(next.autoAllowAll);
      setAutoAllowHighRisk(next.autoAllowHighRisk);
      setTrustUntil(next.trustUntil);
      setTrustRemainingSeconds(next.trustRemainingSeconds);
      setTrustExpired(next.trustExpired);
      setLastReceipt(next.lastReceipt);
      if (next.trustUntil) {
        setTtlChoice(permissionTrustTtlMinutes(next.trustUntil, next.trustRemainingSeconds));
      } else if (options.ttlChoice !== undefined) {
        setTtlChoice(options.ttlChoice);
      } else if (!next.autoAllowAll) {
        setTtlChoice(0);
      }
      onSettingsChangeRef.current?.(toAgentPermissionSettings(next));
    },
    []
  );

  const loadForecast = useCallback(async (targetSessionId?: string): Promise<void> => {
    if (typeof permissionPolicyApi.getPermissionForecast !== 'function') return;
    const token = ++forecastSequenceRef.current;
    try {
      const response = await permissionPolicyApi.getPermissionForecast({
        sessionId: targetSessionId
      });
      if (!mountedRef.current || token !== forecastSequenceRef.current) return;
      if (isFailedResponse(response)) return;
      const normalized = normalizePermissionForecast(extractForecastValue(response));
      if (normalized) setForecast(normalized);
    } catch {
      // 推演失败静默，不阻塞开关
    }
  }, []);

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

  const loadSettings = useCallback(async (): Promise<void> => {
    if (typeof permissionPolicyApi.getPermissionSettings !== 'function') {
      setAutoLoading(false);
      return;
    }
    const token = ++settingsSequenceRef.current;
    setAutoLoading(true);
    try {
      const response = await permissionPolicyApi.getPermissionSettings();
      if (!mountedRef.current || token !== settingsSequenceRef.current) return;
      if (isFailedResponse(response)) return;
      const next = mergePermissionSettings(
        extractSettingsObject(response),
        { ...EMPTY_PERMISSION_SETTINGS },
        { receipt: extractReceiptValue(response) }
      );
      commitSettings(next, { ttlChoice: 0 });
    } catch {
      if (!mountedRef.current || token !== settingsSequenceRef.current) return;
      settingsStateRef.current = { ...EMPTY_PERMISSION_SETTINGS };
      setAutoAllowAll(false);
      setAutoAllowHighRisk(true);
      setTrustUntil(null);
      setTrustRemainingSeconds(null);
      setTrustExpired(false);
      setLastReceipt(null);
      setTtlChoice(0);
    } finally {
      if (mountedRef.current && token === settingsSequenceRef.current) setAutoLoading(false);
    }
  }, [commitSettings]);

  const refreshSettingsAfterExpiry = useCallback(async (): Promise<void> => {
    if (typeof permissionPolicyApi.getPermissionSettings !== 'function') return;
    const token = scopeGenerationRef.current;
    try {
      const response = await permissionPolicyApi.getPermissionSettings();
      if (!mountedRef.current || !openRef.current || token !== scopeGenerationRef.current) return;
      if (isFailedResponse(response)) return;
      const next = mergePermissionSettings(
        extractSettingsObject(response),
        settingsStateRef.current,
        { receipt: extractReceiptValue(response) }
      );
      commitSettings(next, { ttlChoice: 0 });
    } catch {
      // 到期后的设置刷新失败静默，保留本地到期提示
    }
  }, [commitSettings]);

  useEffect(() => {
    mountedRef.current = true;
    const busyRuleIds = busyRuleIdsRef.current;
    return () => {
      mountedRef.current = false;
      loadSequenceRef.current += 1;
      scopeGenerationRef.current += 1;
      settingsSequenceRef.current += 1;
      forecastSequenceRef.current += 1;
      busyRuleIds.clear();
    };
  }, []);

  useEffect(() => {
    if (autoAllowAllProp !== undefined) setAutoAllowAll(autoAllowAllProp);
  }, [autoAllowAllProp]);

  useEffect(() => {
    if (autoAllowHighRiskProp !== undefined) setAutoAllowHighRisk(autoAllowHighRiskProp);
  }, [autoAllowHighRiskProp]);

  useEffect(() => {
    if (trustUntilProp !== undefined) setTrustUntil(trustUntilProp);
  }, [trustUntilProp]);

  useEffect(() => {
    if (trustRemainingSecondsProp !== undefined) {
      setTrustRemainingSeconds(trustRemainingSecondsProp);
    }
  }, [trustRemainingSecondsProp]);

  useEffect(() => {
    if (lastReceiptProp !== undefined) setLastReceipt(lastReceiptProp);
  }, [lastReceiptProp]);

  useEffect(() => {
    if (trustExpiredProp !== undefined) setTrustExpired(trustExpiredProp);
  }, [trustExpiredProp]);

  useEffect(() => {
    if (!open) return;

    loadSequenceRef.current += 1;
    scopeGenerationRef.current += 1;
    busyRuleIdsRef.current.clear();
    autoToggleInFlightRef.current = false;
    expiryHandledRef.current = '';
    forecastSequenceRef.current += 1;
    setRules([]);
    setLoading(true);
    setLoadError('');
    setNotice('');
    setRevokingIds(new Set<string>());
    setRevokeErrors({});
    setForecast(null);
    setClockTick(Date.now());
    const controlledAutoAllow = autoAllowAllPropRef.current !== undefined;
    if (controlledAutoAllow) {
      const initialAutoAllow = autoAllowAllPropRef.current === true;
      const initialHighRisk = autoAllowHighRiskPropRef.current !== false;
      const initialUntil = trustUntilPropRef.current ?? null;
      const initialRemaining = trustRemainingSecondsPropRef.current ?? null;
      const initialExpired = trustExpiredPropRef.current === true;
      const initialReceipt = lastReceiptPropRef.current ?? null;
      settingsStateRef.current = {
        autoAllowAll: initialAutoAllow,
        autoAllowHighRisk: initialHighRisk,
        trustUntil: initialUntil,
        trustRemainingSeconds: initialRemaining,
        trustExpired: initialExpired,
        lastReceipt: initialReceipt
      };
      setAutoAllowAll(initialAutoAllow);
      setAutoAllowHighRisk(initialHighRisk);
      setTrustUntil(initialUntil);
      setTrustRemainingSeconds(initialRemaining);
      setTrustExpired(initialExpired);
      setLastReceipt(initialReceipt);
      setTtlChoice(initialUntil ? permissionTrustTtlMinutes(initialUntil, initialRemaining) : 0);
    } else {
      settingsStateRef.current = { ...EMPTY_PERMISSION_SETTINGS };
      setAutoAllowAll(false);
      setAutoAllowHighRisk(true);
      setTrustUntil(null);
      setTrustRemainingSeconds(null);
      setTrustExpired(false);
      setLastReceipt(null);
      setTtlChoice(0);
    }
    setAutoError('');
    setAutoSaving(false);
    setAutoLoading(!controlledAutoAllow);
    if (!controlledAutoAllow) void loadSettings();
    void loadForecast(sessionId);
    void loadRules(sessionId, workspaceId);

    const busyRuleIds = busyRuleIdsRef.current;
    return () => {
      loadSequenceRef.current += 1;
      scopeGenerationRef.current += 1;
      settingsSequenceRef.current += 1;
      forecastSequenceRef.current += 1;
      busyRuleIds.clear();
    };
  }, [loadForecast, loadRules, loadSettings, open, sessionId, workspaceId]);

  const groups = useMemo(() => groupRulesByScope(rules), [rules]);

  const trustUntilMs = trustUntil ? Date.parse(trustUntil) : Number.NaN;
  const hasTrustUntil = Boolean(trustUntil) && Number.isFinite(trustUntilMs);
  const liveRemaining =
    autoAllowAll && hasTrustUntil
      ? Math.max(0, Math.floor((trustUntilMs - clockTick) / 1000))
      : null;
  const displayedTtl: PermissionTrustTtl =
    autoAllowAll && hasTrustUntil
      ? permissionTrustTtlMinutes(trustUntil, liveRemaining)
      : ttlChoice;

  useEffect(() => {
    if (!autoAllowAll || !hasTrustUntil) return;
    setClockTick(Date.now());
    const timer = window.setInterval(() => setClockTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [autoAllowAll, hasTrustUntil, trustUntil]);

  useEffect(() => {
    if (!autoAllowAll || !hasTrustUntil || liveRemaining === null || liveRemaining > 0) return;
    const key = trustUntil || '';
    if (!key || expiryHandledRef.current === key) return;
    expiryHandledRef.current = key;
    const next: PermissionSettingsState = {
      ...settingsStateRef.current,
      autoAllowAll: false,
      trustUntil: null,
      trustRemainingSeconds: 0,
      trustExpired: true
    };
    commitSettings(next, { ttlChoice: 0 });
    onAutoAllowAllChangeRef.current?.(false);
    void refreshSettingsAfterExpiry();
  }, [
    autoAllowAll,
    hasTrustUntil,
    liveRemaining,
    trustUntil,
    commitSettings,
    refreshSettingsAfterExpiry
  ]);

  function handleClose(): void {
    loadSequenceRef.current += 1;
    scopeGenerationRef.current += 1;
    settingsSequenceRef.current += 1;
    forecastSequenceRef.current += 1;
    busyRuleIdsRef.current.clear();
    autoToggleInFlightRef.current = false;
    onClose();
  }

  async function persistAutoSettings(
    body: AgentPermissionSettingsBody,
    mergeOptions: MergePermissionSettingsOptions,
    options: { ttlChoice?: PermissionTrustTtl; changeAuto?: boolean } = {}
  ): Promise<void> {
    if (autoLoading || autoSaving || autoToggleInFlightRef.current) return;
    if (typeof permissionPolicyApi.setPermissionSettings !== 'function') {
      setAutoError('切换失败，请重试');
      return;
    }
    const token = scopeGenerationRef.current;
    autoToggleInFlightRef.current = true;
    setAutoSaving(true);
    setAutoError('');
    try {
      const response = await permissionPolicyApi.setPermissionSettings(body);
      if (!mountedRef.current || token !== scopeGenerationRef.current) return;
      if (isFailedResponse(response)) throw new Error('permission settings failed');
      const next = mergePermissionSettings(
        extractSettingsObject(response),
        settingsStateRef.current,
        {
          ...mergeOptions,
          receipt: extractReceiptValue(response)
        }
      );
      const responseForecast = normalizePermissionForecast(extractForecastValue(response));
      if (responseForecast) setForecast(responseForecast);
      commitSettings(next, { ttlChoice: options.ttlChoice });
      setAutoError('');
      if (options.changeAuto) onAutoAllowAllChangeRef.current?.(next.autoAllowAll);
    } catch {
      if (!mountedRef.current || token !== scopeGenerationRef.current) return;
      setAutoError('切换失败，请重试');
    } finally {
      autoToggleInFlightRef.current = false;
      if (mountedRef.current && token === scopeGenerationRef.current) {
        setAutoSaving(false);
      }
    }
  }

  function toggleAutoAllow(): void {
    if (autoAllowAll) {
      void persistAutoSettings(
        { autoAllowAll: false },
        { autoAllowAll: false, trustExpired: false, trustUntil: null },
        { ttlChoice: 0, changeAuto: true }
      );
      return;
    }
    const allowHighRisk = autoAllowHighRisk !== false;
    const ttl = ttlChoice;
    const body: AgentPermissionSettingsBody = {
      autoAllowAll: true,
      autoAllowHighRisk: allowHighRisk,
      ttlMinutes: ttl,
      ...(sessionId ? { sessionId } : {})
    };
    void persistAutoSettings(
      body,
      {
        autoAllowAll: true,
        autoAllowHighRisk: allowHighRisk,
        trustExpired: false,
        trustUntil: ttl === 0 ? null : undefined
      },
      { ttlChoice: ttl, changeAuto: true }
    );
  }

  function selectScope(allowHighRisk: boolean): void {
    const current = autoAllowHighRisk !== false;
    if (current === allowHighRisk) return;
    if (!autoAllowAll) {
      setAutoAllowHighRisk(allowHighRisk);
      return;
    }
    const body: AgentPermissionSettingsBody = {
      autoAllowAll: true,
      autoAllowHighRisk: allowHighRisk,
      ...(sessionId ? { sessionId } : {})
    };
    void persistAutoSettings(
      body,
      { autoAllowAll: true, autoAllowHighRisk: allowHighRisk, trustExpired: false },
      { changeAuto: false }
    );
  }

  function selectTtl(next: PermissionTrustTtl): void {
    if (!autoAllowAll) {
      setTtlChoice(next);
      return;
    }
    if (displayedTtl === next) return;
    const body: AgentPermissionSettingsBody = {
      autoAllowAll: true,
      ttlMinutes: next,
      ...(sessionId ? { sessionId } : {})
    };
    void persistAutoSettings(
      body,
      {
        autoAllowAll: true,
        trustExpired: false,
        trustUntil: next === 0 ? null : undefined
      },
      { ttlChoice: next, changeAuto: false }
    );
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
  const allowHighRiskActive = autoAllowHighRisk !== false;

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

          <section
            className="ao-permission-auto"
            data-testid="permission-auto-allow"
            aria-label="自动允许总开关"
          >
            <div className="ao-permission-auto__copy">
              <span className="ao-permission-eyebrow">总开关</span>
              <h3>自动允许所有权限请求</h3>
              <p>
                开启后，主会话与后台 Agent
                的「需要你确认」会直接自动放行，不再弹出等待确认；关闭后恢复逐项确认。
              </p>
              {autoAllowAll ? (
                <p
                  className="ao-permission-auto__warn"
                  role="status"
                  data-testid="permission-auto-allow-warning"
                >
                  {allowHighRiskActive
                    ? '已开启：所有工具请求（含高风险）都会自动放行，请仅在信任的本地任务期间使用。'
                    : '已开启：低 / 中风险工具请求自动放行，高风险仍需你确认。'}
                </p>
              ) : null}
              {autoAllowAll && hasTrustUntil && liveRemaining !== null && liveRemaining > 0 ? (
                <p
                  className="ao-permission-auto__countdown"
                  role="status"
                  data-testid="permission-auto-allow-countdown"
                >
                  信任剩余 {formatTrustCountdown(liveRemaining)}（到期自动恢复逐项确认）
                </p>
              ) : null}
              {trustExpired ? (
                <p
                  className="ao-permission-auto__expired"
                  role="status"
                  data-testid="permission-auto-allow-expired"
                >
                  上次信任已到期，已恢复逐项确认。
                </p>
              ) : null}
              {autoError ? (
                <p
                  className="ao-permission-auto__error"
                  role="alert"
                  data-testid="permission-auto-allow-error"
                >
                  {autoError}
                </p>
              ) : null}
            </div>
            <div className="ao-permission-auto__control">
              <span className="ao-permission-auto__state" data-testid="permission-auto-allow-state">
                {autoAllowAll ? '已开启' : '已关闭'}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={autoAllowAll}
                aria-label="自动允许所有权限请求"
                className={`ao-switch${autoAllowAll ? ' is-on' : ''}`}
                data-testid="permission-auto-allow-switch"
                disabled={autoLoading || autoSaving}
                onClick={toggleAutoAllow}
              >
                <span className="ao-switch__knob" aria-hidden="true" />
              </button>
            </div>
          </section>

          <section
            className="ao-permission-trust"
            aria-label="信任阶梯"
            data-testid="permission-trust-ladder"
          >
            {autoAllowAll ? (
              <div className="ao-permission-trust__row">
                <span className="ao-permission-trust__label">放行档位</span>
                <div className="ao-permission-segmented" role="group" aria-label="自动放行档位">
                  <button
                    type="button"
                    className={`ao-permission-segmented__button${
                      allowHighRiskActive ? ' is-active' : ''
                    }`}
                    aria-pressed={allowHighRiskActive}
                    data-testid="permission-auto-allow-scope-all"
                    disabled={autoLoading || autoSaving}
                    onClick={() => selectScope(true)}
                  >
                    全部（含高风险）
                  </button>
                  <button
                    type="button"
                    className={`ao-permission-segmented__button${
                      !allowHighRiskActive ? ' is-active' : ''
                    }`}
                    aria-pressed={!allowHighRiskActive}
                    data-testid="permission-auto-allow-scope-safe"
                    disabled={autoLoading || autoSaving}
                    onClick={() => selectScope(false)}
                  >
                    仅低 / 中风险
                  </button>
                </div>
              </div>
            ) : null}
            <div className="ao-permission-trust__row">
              <span className="ao-permission-trust__label">信任时限</span>
              <div className="ao-permission-segmented" role="group" aria-label="信任时限">
                <button
                  type="button"
                  className={`ao-permission-segmented__button${
                    displayedTtl === 0 ? ' is-active' : ''
                  }`}
                  aria-pressed={displayedTtl === 0}
                  data-testid="permission-auto-allow-ttl-none"
                  disabled={autoLoading || autoSaving}
                  onClick={() => selectTtl(0)}
                >
                  不限时
                </button>
                <button
                  type="button"
                  className={`ao-permission-segmented__button${
                    displayedTtl === 30 ? ' is-active' : ''
                  }`}
                  aria-pressed={displayedTtl === 30}
                  data-testid="permission-auto-allow-ttl-30"
                  disabled={autoLoading || autoSaving}
                  onClick={() => selectTtl(30)}
                >
                  30 分钟
                </button>
                <button
                  type="button"
                  className={`ao-permission-segmented__button${
                    displayedTtl === 60 ? ' is-active' : ''
                  }`}
                  aria-pressed={displayedTtl === 60}
                  data-testid="permission-auto-allow-ttl-60"
                  disabled={autoLoading || autoSaving}
                  onClick={() => selectTtl(60)}
                >
                  1 小时
                </button>
              </div>
            </div>
          </section>

          <section
            className="ao-permission-forecast"
            data-testid="permission-forecast"
            aria-label="权限推演"
          >
            <span className="ao-permission-eyebrow">开启前预览</span>
            <h3>推演</h3>
            {forecast ? (
              <>
                <p
                  className="ao-permission-forecast__summary"
                  data-testid="permission-forecast-summary"
                >
                  {permissionForecastSummary(forecast, allowHighRiskActive)}
                </p>
                <p
                  className="ao-permission-forecast__confidence"
                  data-testid="permission-forecast-confidence"
                >
                  置信度：{permissionForecastConfidenceLabel(forecast.confidence)}
                </p>
                {forecast.byTool.length > 0 ? (
                  <ul className="ao-permission-forecast__tools">
                    {forecast.byTool.slice(0, 5).map((tool, index) => (
                      <li key={`${tool.toolKey}-${index}`} data-testid="permission-forecast-tool">
                        {permissionForecastToolLabel(tool)}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            ) : (
              <p className="ao-permission-forecast__summary" role="status">
                正在推演…
              </p>
            )}
          </section>

          {lastReceipt ? (
            <section
              className="ao-permission-receipt"
              data-testid="permission-trust-receipt"
              aria-label="上次信任回执"
            >
              <span className="ao-permission-eyebrow">信任回执</span>
              <p>{permissionTrustReceiptText(lastReceipt)}</p>
            </section>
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
