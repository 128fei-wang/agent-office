import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api } from '../../api/client';
import type {
  CommitMemberResult,
  CommitTaskFolderBody,
  CreateMultiRepoPrRollupBody,
  CreateMultiRepoMemberBody,
  CreateMultiRepoProjectBody,
  MultiRepoMember,
  MultiRepoProject,
  MultiRepoPrRollup,
  MultiRepoPrRollupResult,
  ReleaseTaskFolderBody,
  TaskFolderDetail,
  TaskFolderSummary
} from '../../api/types';
import { formatTime } from '../../utils/format';
import { Modal } from '../modal/Modal';
import {
  extractCommitResults,
  extractErrorPayload,
  extractPrRollupResults,
  formatInspectMember,
  isReleasedStatus,
  multiRepoErrorText,
  normalizeCommitResults,
  normalizeCreatePrRollupResult,
  normalizeMultiRepoPrRollup,
  normalizeMultiRepoProject,
  normalizeMultiRepoProjects,
  normalizeReleaseResult,
  normalizeScanResult,
  normalizeTaskFolderDetail,
  normalizeTaskFolderInspect,
  normalizeTaskFolderSummary,
  normalizeTaskFolders,
  rollupReasonLabel,
  safeRepoBranch,
  safePrUrl,
  skippedReasonLabel,
  summarizeInspect,
  validateCommitMessage
} from './multiRepoUtils';
import './multirepo.css';

export interface MultiRepoModalProps {
  open: boolean;
  onClose: () => void;
}

interface FolderSuccessState {
  branch: string;
  workspaceId: string;
  workspaceName: string;
}

interface ReleaseSuccessState {
  residual: boolean;
}

interface CommitOutcomeState {
  results: CommitMemberResult[];
  partial: boolean;
}

interface PrRollupOutcomeState {
  results: MultiRepoPrRollupResult[];
  partial: boolean;
}

function prStateLabel(value: string): string {
  switch (value) {
    case 'ready':
      return '可创建 PR';
    case 'existing':
      return '已有 PR';
    case 'blocked':
      return '暂不可创建';
    case 'non_git':
      return '非 Git';
    case 'missing':
      return '缺失';
    default:
      return value || '待检查';
  }
}

function prStateTone(value: string): string {
  if (value === 'ready') return 'is-success';
  if (value === 'existing') return 'is-success';
  if (value === 'missing') return 'is-danger';
  if (value === 'non_git') return 'is-muted';
  return 'is-warning';
}

function remoteStatusLabel(value: string): string {
  switch (value) {
    case 'present':
      return '远端分支已存在';
    case 'missing':
      return '远端分支未推送';
    case 'unavailable':
      return '远端状态不可用';
    case 'no_remote':
      return '未配置 remote';
    case 'no_branch':
      return '无当前分支';
    default:
      return value || '未知远端状态';
  }
}

function rollupResultLabel(value: string): string {
  switch (value) {
    case 'created':
      return '已创建';
    case 'existing':
      return '已有 PR';
    case 'failed':
      return '失败';
    case 'skipped':
      return '跳过';
    default:
      return value || '未处理';
  }
}

function rollupLastRecordSummary(results: MultiRepoPrRollupResult[]): string {
  if (!results.length) return '无逐仓结果';
  const created = results.filter((row) => row.status === 'created').length;
  const existing = results.filter((row) => row.status === 'existing').length;
  const failed = results.filter((row) => row.status === 'failed').length;
  const skipped = results.filter((row) => row.status === 'skipped').length;
  return [
    created ? `新建 ${created}` : '',
    existing ? `已有 ${existing}` : '',
    failed ? `失败 ${failed}` : '',
    skipped ? `跳过 ${skipped}` : ''
  ]
    .filter(Boolean)
    .join('，');
}

export function MultiRepoModal({ open, onClose }: MultiRepoModalProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const rootInputId = `${baseId}-root`;
  const projectNameId = `${baseId}-project-name`;
  const branchInputId = `${baseId}-branch`;
  const commitMessageId = `${baseId}-commit-message`;
  const commitMessageErrorId = `${baseId}-commit-message-error`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const [projects, setProjects] = useState<MultiRepoProject[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsError, setProjectsError] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState('');

  const [scanRoot, setScanRoot] = useState('');
  const [scannedRoot, setScannedRoot] = useState('');
  const [scanMembers, setScanMembers] = useState<MultiRepoMember[]>([]);
  const [selectedMembers, setSelectedMembers] = useState<Record<string, boolean>>({});
  const [baseBranches, setBaseBranches] = useState<Record<string, string>>({});
  const [projectName, setProjectName] = useState('');
  const [scanBusy, setScanBusy] = useState(false);
  const [scanError, setScanError] = useState('');
  const [scanNotice, setScanNotice] = useState('');
  const [createProjectBusy, setCreateProjectBusy] = useState(false);
  const [projectError, setProjectError] = useState('');
  const [projectSuccess, setProjectSuccess] = useState('');
  const [deletedNotice, setDeletedNotice] = useState('');

  const [taskFolders, setTaskFolders] = useState<TaskFolderSummary[]>([]);
  const [foldersLoading, setFoldersLoading] = useState(false);
  const [foldersError, setFoldersError] = useState('');
  const [selectedFolderId, setSelectedFolderId] = useState('');
  const [branchInput, setBranchInput] = useState('');
  const [createFolderBusy, setCreateFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState('');
  const [folderSuccess, setFolderSuccess] = useState<FolderSuccessState | null>(null);
  const [inspectDetail, setInspectDetail] = useState<TaskFolderDetail | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState('');
  const [workspaceNames, setWorkspaceNames] = useState<Record<string, string>>({});

  const [commitPanelOpen, setCommitPanelOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [commitMessageError, setCommitMessageError] = useState('');
  const [commitBusy, setCommitBusy] = useState(false);
  const [commitOutcome, setCommitOutcome] = useState<CommitOutcomeState | null>(null);
  const [releasePanelOpen, setReleasePanelOpen] = useState(false);
  const [releaseForce, setReleaseForce] = useState(false);
  const [releaseBusy, setReleaseBusy] = useState(false);
  const [releaseSuccess, setReleaseSuccess] = useState<ReleaseSuccessState | null>(null);
  const [prRollupPanelOpen, setPrRollupPanelOpen] = useState(false);
  const [prRollup, setPrRollup] = useState<MultiRepoPrRollup | null>(null);
  const [prRollupLoading, setPrRollupLoading] = useState(false);
  const [prRollupError, setPrRollupError] = useState('');
  const [prConfirmOpen, setPrConfirmOpen] = useState(false);
  const [prCreateBusy, setPrCreateBusy] = useState(false);
  const [prCreateError, setPrCreateError] = useState('');
  const [prNotice, setPrNotice] = useState('');
  const [prOutcome, setPrOutcome] = useState<PrRollupOutcomeState | null>(null);
  const [deletePanelOpen, setDeletePanelOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [syncError, setSyncError] = useState('');

  const selectedProjectIdRef = useRef(selectedProjectId);
  const selectedFolderIdRef = useRef(selectedFolderId);
  const taskFoldersRef = useRef(taskFolders);
  selectedProjectIdRef.current = selectedProjectId;
  selectedFolderIdRef.current = selectedFolderId;
  taskFoldersRef.current = taskFolders;

  const projectsRequestRef = useRef(0);
  const projectsLoadingRef = useRef(false);
  const foldersRequestRef = useRef(0);
  const inspectRequestRef = useRef(0);
  const inspectLoadingRef = useRef(false);
  const inspectFolderRef = useRef('');
  const prRollupRequestRef = useRef(0);
  const prRollupLoadingRef = useRef(false);
  const prCreateBusyRef = useRef(false);
  const scanBusyRef = useRef(false);
  const createProjectBusyRef = useRef(false);
  const createFolderBusyRef = useRef(false);
  const commitBusyRef = useRef(false);
  const releaseBusyRef = useRef(false);
  const deleteBusyRef = useRef(false);

  const selectedProject = projects.find((project) => project.id === selectedProjectId) || null;
  const selectedFolder =
    taskFolders.find((folder) => folder.id === selectedFolderId) ||
    (inspectDetail?.taskFolder.id === selectedFolderId ? inspectDetail.taskFolder : null);
  const selectedReleased =
    isReleasedStatus(selectedFolder?.status) || isReleasedStatus(inspectDetail?.taskFolder.status);
  const selectedWorkspaceName = selectedFolder?.workspaceId
    ? workspaceNames[selectedFolder.workspaceId] || ''
    : '';
  const showProjectsLoading = projectsLoading || (open && !projectsLoaded && !projectsError);
  const modalBusy =
    showProjectsLoading ||
    scanBusy ||
    createProjectBusy ||
    foldersLoading ||
    createFolderBusy ||
    inspectLoading ||
    commitBusy ||
    releaseBusy ||
    prRollupLoading ||
    prCreateBusy ||
    deleteBusy;

  const mergeFolderSummary = useCallback((folder: TaskFolderSummary) => {
    const current = taskFoldersRef.current;
    const existing = current.find((item) => item.id === folder.id);
    const merged = existing
      ? {
          ...existing,
          ...folder,
          members: folder.members.length ? folder.members : existing.members
        }
      : folder;
    const next = existing
      ? current.map((item) => (item.id === folder.id ? merged : item))
      : [merged, ...current];
    taskFoldersRef.current = next;
    setTaskFolders(next);
  }, []);

  const loadInspect = useCallback(
    async (folderId: string) => {
      if (!folderId || !openRef.current) return;
      if (inspectLoadingRef.current && inspectFolderRef.current === folderId) return;

      const requestId = inspectRequestRef.current + 1;
      inspectRequestRef.current = requestId;
      inspectLoadingRef.current = true;
      inspectFolderRef.current = folderId;
      setInspectLoading(true);
      setInspectError('');

      try {
        const raw = (await api.getMultiRepoTaskFolder(folderId)) as unknown;
        if (!openRef.current || requestId !== inspectRequestRef.current) return;
        const fallback = taskFoldersRef.current.find((folder) => folder.id === folderId) || null;
        const detail = normalizeTaskFolderDetail(raw, fallback);
        if (!detail) {
          setInspectError('Task Folder 详情响应格式无法识别，请刷新重试');
          return;
        }
        setInspectDetail(detail);
        mergeFolderSummary(detail.taskFolder);
      } catch (err) {
        if (!openRef.current || requestId !== inspectRequestRef.current) return;
        setInspectError(multiRepoErrorText(err));
      } finally {
        if (requestId === inspectRequestRef.current) {
          inspectLoadingRef.current = false;
          inspectFolderRef.current = '';
          setInspectLoading(false);
        }
      }
    },
    [mergeFolderSummary]
  );

  const loadTaskFolders = useCallback(
    async (
      projectId: string,
      options: {
        preferredFolderId?: string;
        inspect?: boolean;
        clear?: boolean;
      } = {}
    ) => {
      if (!projectId || !openRef.current) return;
      const requestId = foldersRequestRef.current + 1;
      foldersRequestRef.current = requestId;
      setFoldersLoading(true);
      setFoldersError('');

      if (options.clear) {
        taskFoldersRef.current = [];
        setTaskFolders([]);
      }

      try {
        const raw = (await api.listMultiRepoTaskFolders(projectId)) as unknown;
        if (!openRef.current || requestId !== foldersRequestRef.current) return;
        const rows = normalizeTaskFolders(raw);
        taskFoldersRef.current = rows;
        setTaskFolders(rows);

        const desired = options.preferredFolderId ?? selectedFolderIdRef.current;
        const chosen = rows.find((folder) => folder.id === desired);
        if (chosen) {
          selectedFolderIdRef.current = chosen.id;
          setSelectedFolderId(chosen.id);
          if (options.inspect !== false) void loadInspect(chosen.id);
        } else if (desired) {
          selectedFolderIdRef.current = '';
          setSelectedFolderId('');
          setInspectDetail(null);
          setInspectError('');
        }
      } catch (err) {
        if (!openRef.current || requestId !== foldersRequestRef.current) return;
        setFoldersError(multiRepoErrorText(err));
      } finally {
        if (requestId === foldersRequestRef.current) setFoldersLoading(false);
      }
    },
    [loadInspect]
  );

  const clearFolderSelection = useCallback(() => {
    foldersRequestRef.current += 1;
    inspectRequestRef.current += 1;
    selectedFolderIdRef.current = '';
    taskFoldersRef.current = [];
    inspectLoadingRef.current = false;
    inspectFolderRef.current = '';
    setSelectedFolderId('');
    setTaskFolders([]);
    setInspectDetail(null);
    setInspectError('');
    setInspectLoading(false);
    setFoldersLoading(false);
    setFoldersError('');
  }, []);

  const resetPrRollupState = useCallback(() => {
    prRollupRequestRef.current += 1;
    prRollupLoadingRef.current = false;
    prCreateBusyRef.current = false;
    setPrRollupPanelOpen(false);
    setPrRollup(null);
    setPrRollupLoading(false);
    setPrRollupError('');
    setPrConfirmOpen(false);
    setPrCreateBusy(false);
    setPrCreateError('');
    setPrNotice('');
    setPrOutcome(null);
  }, []);

  const loadPrRollup = useCallback(async (folderId: string) => {
    if (!folderId || !openRef.current || prRollupLoadingRef.current) return;
    const requestId = prRollupRequestRef.current + 1;
    prRollupRequestRef.current = requestId;
    prRollupLoadingRef.current = true;
    setPrRollupLoading(true);
    setPrRollupError('');
    try {
      const raw = (await api.getMultiRepoPrRollup(folderId)) as unknown;
      if (
        !openRef.current ||
        requestId !== prRollupRequestRef.current ||
        selectedFolderIdRef.current !== folderId
      ) {
        return;
      }
      const normalized = normalizeMultiRepoPrRollup(raw);
      if (!normalized) {
        setPrRollupError('PR Rollup 响应格式无法识别，请刷新重试');
        return;
      }
      setPrRollup(normalized);
      setPrRollupError('');
    } catch (err) {
      if (
        !openRef.current ||
        requestId !== prRollupRequestRef.current ||
        selectedFolderIdRef.current !== folderId
      ) {
        return;
      }
      setPrRollupError(multiRepoErrorText(err));
    } finally {
      if (requestId === prRollupRequestRef.current) {
        prRollupLoadingRef.current = false;
        setPrRollupLoading(false);
      }
    }
  }, []);

  const loadProjects = useCallback(
    async (
      options: {
        preferredProjectId?: string;
        silent?: boolean;
        loadFolders?: boolean;
        clearSelection?: boolean;
      } = {}
    ) => {
      if (!openRef.current || (projectsLoadingRef.current && !options.silent)) return;
      const requestId = projectsRequestRef.current + 1;
      projectsRequestRef.current = requestId;
      projectsLoadingRef.current = true;
      if (!options.silent) {
        setProjectsLoading(true);
        setProjectsError('');
        setSyncError('');
      }

      try {
        const raw = (await api.listMultiRepoProjects()) as unknown;
        if (!openRef.current || requestId !== projectsRequestRef.current) return;
        const rows = normalizeMultiRepoProjects(raw);
        setProjects(rows);
        setProjectsLoaded(true);
        setProjectsError('');

        const previousProjectId = selectedProjectIdRef.current;
        const preferred = options.clearSelection
          ? ''
          : (options.preferredProjectId ?? previousProjectId);
        const nextProjectId = options.clearSelection
          ? ''
          : rows.find((project) => project.id === preferred)?.id || rows[0]?.id || '';

        if (!nextProjectId) {
          selectedProjectIdRef.current = '';
          setSelectedProjectId('');
          clearFolderSelection();
          return;
        }

        if (nextProjectId !== previousProjectId) {
          clearFolderSelection();
        }
        selectedProjectIdRef.current = nextProjectId;
        setSelectedProjectId(nextProjectId);

        if (options.loadFolders !== false) {
          void loadTaskFolders(nextProjectId, { clear: nextProjectId !== previousProjectId });
        }
      } catch (err) {
        if (!openRef.current || requestId !== projectsRequestRef.current) return;
        const message = multiRepoErrorText(err);
        if (options.silent) setSyncError(`刷新多仓项目失败：${message}`);
        else setProjectsError(message);
        setProjectsLoaded(true);
      } finally {
        if (requestId === projectsRequestRef.current) {
          projectsLoadingRef.current = false;
          setProjectsLoading(false);
        }
      }
    },
    [clearFolderSelection, loadTaskFolders]
  );

  const refreshAfterMutation = useCallback(
    async (projectId: string, folderId: string) => {
      setSyncError('');
      try {
        const rawFolders = (await api.listMultiRepoTaskFolders(projectId)) as unknown;
        if (!openRef.current || selectedProjectIdRef.current !== projectId) return;
        const rows = normalizeTaskFolders(rawFolders);
        taskFoldersRef.current = rows;
        setTaskFolders(rows);
      } catch (err) {
        if (openRef.current && selectedProjectIdRef.current === projectId) {
          setSyncError(`刷新 Task Folder 列表失败：${multiRepoErrorText(err)}`);
        }
      }

      if (
        !folderId ||
        !openRef.current ||
        selectedProjectIdRef.current !== projectId ||
        selectedFolderIdRef.current !== folderId
      ) {
        return;
      }
      const requestId = inspectRequestRef.current + 1;
      inspectRequestRef.current = requestId;
      inspectLoadingRef.current = true;
      inspectFolderRef.current = folderId;
      setInspectLoading(true);
      try {
        const raw = (await api.getMultiRepoTaskFolder(folderId)) as unknown;
        if (
          !openRef.current ||
          requestId !== inspectRequestRef.current ||
          selectedFolderIdRef.current !== folderId
        ) {
          return;
        }
        const fallback = taskFoldersRef.current.find((folder) => folder.id === folderId) || null;
        const detail = normalizeTaskFolderDetail(raw, fallback);
        if (detail) {
          setInspectDetail(detail);
          mergeFolderSummary(detail.taskFolder);
        }
      } catch (err) {
        if (openRef.current && requestId === inspectRequestRef.current) {
          setSyncError(`刷新 Task Folder 检查结果失败：${multiRepoErrorText(err)}`);
        }
      } finally {
        if (requestId === inspectRequestRef.current) {
          inspectLoadingRef.current = false;
          inspectFolderRef.current = '';
          setInspectLoading(false);
        }
      }
    },
    [mergeFolderSummary]
  );

  useEffect(() => {
    if (!open) {
      projectsRequestRef.current += 1;
      foldersRequestRef.current += 1;
      inspectRequestRef.current += 1;
      projectsLoadingRef.current = false;
      inspectLoadingRef.current = false;
      inspectFolderRef.current = '';
      scanBusyRef.current = false;
      createProjectBusyRef.current = false;
      createFolderBusyRef.current = false;
      commitBusyRef.current = false;
      releaseBusyRef.current = false;
      deleteBusyRef.current = false;
      setProjectsLoading(false);
      setFoldersLoading(false);
      setInspectLoading(false);
      setScanBusy(false);
      setCreateProjectBusy(false);
      setCreateFolderBusy(false);
      setCommitBusy(false);
      setReleaseBusy(false);
      setDeleteBusy(false);
      setCommitPanelOpen(false);
      setReleasePanelOpen(false);
      setDeletePanelOpen(false);
      setCommitMessageError('');
      resetPrRollupState();
      return;
    }

    setActionError('');
    setSyncError('');
    setScanError('');
    setProjectError('');
    setFolderError('');
    setInspectError('');
    setDeletedNotice('');
    setCommitOutcome(null);
    setReleaseSuccess(null);
    setCommitPanelOpen(false);
    setReleasePanelOpen(false);
    setDeletePanelOpen(false);
    resetPrRollupState();
    void loadProjects();
  }, [open, loadProjects, resetPrRollupState]);

  function adjustProjectActiveCount(projectId: string, delta: number): void {
    setProjects((current) =>
      current.map((project) =>
        project.id === projectId
          ? {
              ...project,
              activeTaskFolderCount: Math.max(0, project.activeTaskFolderCount + delta)
            }
          : project
      )
    );
  }

  function applyInspectPayload(folderId: string, rawInspect: unknown, rawFolder?: unknown): void {
    const inspect = normalizeTaskFolderInspect(rawInspect);
    if (!inspect) return;
    const normalizedFolder = normalizeTaskFolderSummary(rawFolder);
    const fallback =
      normalizedFolder ||
      taskFoldersRef.current.find((folder) => folder.id === folderId) ||
      normalizeTaskFolderSummary({
        id: folderId,
        branch: inspect.branch,
        path: inspect.path,
        status: 'active'
      });
    if (!fallback) return;
    mergeFolderSummary(fallback);
    setInspectDetail({ taskFolder: fallback, inspect });
  }

  async function handleScan(): Promise<void> {
    if (scanBusyRef.current) return;
    setScanError('');
    setScanNotice('');
    setProjectError('');
    setProjectSuccess('');
    const root = scanRoot.trim();
    if (!root) {
      setScanError('请输入多仓父目录绝对路径');
      return;
    }

    scanBusyRef.current = true;
    setScanBusy(true);
    try {
      const raw = (await api.scanMultiRepo(root)) as unknown;
      if (!openRef.current) return;
      const result = normalizeScanResult(raw);
      const nextSelected: Record<string, boolean> = {};
      const nextBranches: Record<string, string> = {};
      result.members.forEach((member) => {
        nextSelected[member.name] = member.kind === 'git';
        nextBranches[member.name] = member.baseBranch;
      });
      setScanRoot(result.root || root);
      setScannedRoot(result.root || root);
      setScanMembers(result.members);
      setSelectedMembers(nextSelected);
      setBaseBranches(nextBranches);
      setProjectName('');
      setScanNotice(
        result.members.length
          ? `扫描完成，发现 ${result.members.length} 个直接子目录成员`
          : '扫描完成，未发现可直接加入的多仓成员'
      );
    } catch (err) {
      if (openRef.current) setScanError(multiRepoErrorText(err));
    } finally {
      scanBusyRef.current = false;
      if (openRef.current) setScanBusy(false);
    }
  }

  function handleRootChange(value: string): void {
    setScanRoot(value);
    setScanError('');
    setScanNotice('');
    setProjectError('');
    setProjectSuccess('');
    if (value.trim() !== scannedRoot) {
      setScannedRoot('');
      setScanMembers([]);
      setSelectedMembers({});
      setBaseBranches({});
      setProjectName('');
    }
  }

  async function handleCreateProject(): Promise<void> {
    if (createProjectBusyRef.current) return;
    setProjectError('');
    setProjectSuccess('');
    if (!scannedRoot) {
      setProjectError('请先扫描父目录，再创建多仓项目');
      return;
    }
    const chosen = scanMembers.filter((member) => selectedMembers[member.name]);
    if (!chosen.length) {
      setProjectError('请至少勾选一个项目成员');
      return;
    }

    const members: CreateMultiRepoMemberBody[] = chosen.map((member) => {
      if (member.kind === 'git') {
        const entry: CreateMultiRepoMemberBody = { name: member.name, kind: 'git' };
        const baseBranch = (baseBranches[member.name] || '').trim();
        if (baseBranch) entry.baseBranch = baseBranch;
        if (member.remote) entry.remote = member.remote;
        return entry;
      }
      return { name: member.name, kind: 'dir' };
    });
    const body: CreateMultiRepoProjectBody = { root: scannedRoot, members };
    const trimmedName = projectName.trim();
    if (trimmedName) body.name = trimmedName;

    createProjectBusyRef.current = true;
    setCreateProjectBusy(true);
    try {
      const raw = (await api.createMultiRepoProject(body)) as unknown;
      if (!openRef.current) return;
      const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const created = normalizeMultiRepoProject(record.project);
      if (!created) throw new Error('创建多仓项目响应缺少项目信息');

      setProjects((current) => [created, ...current.filter((item) => item.id !== created.id)]);
      selectedProjectIdRef.current = created.id;
      setSelectedProjectId(created.id);
      clearFolderSelection();
      setScanRoot('');
      setProjectName('');
      setScannedRoot('');
      setScanMembers([]);
      setSelectedMembers({});
      setBaseBranches({});
      setScanNotice('');
      setProjectSuccess(`已创建多仓项目“${created.name}”`);
      void loadTaskFolders(created.id, { clear: true });
      void loadProjects({
        silent: true,
        loadFolders: false
      });
    } catch (err) {
      if (openRef.current) setProjectError(multiRepoErrorText(err));
    } finally {
      createProjectBusyRef.current = false;
      if (openRef.current) setCreateProjectBusy(false);
    }
  }

  function selectProject(projectId: string): void {
    if (projectId === selectedProjectIdRef.current) return;
    selectedProjectIdRef.current = projectId;
    setSelectedProjectId(projectId);
    clearFolderSelection();
    setActionError('');
    setSyncError('');
    setFolderError('');
    setFolderSuccess(null);
    setCommitPanelOpen(false);
    setReleasePanelOpen(false);
    setReleaseSuccess(null);
    setCommitOutcome(null);
    setDeletePanelOpen(false);
    setDeletedNotice('');
    resetPrRollupState();
    void loadTaskFolders(projectId, { clear: true });
  }

  function selectFolder(folderId: string): void {
    selectedFolderIdRef.current = folderId;
    setSelectedFolderId(folderId);
    setInspectError('');
    setActionError('');
    setSyncError('');
    setCommitPanelOpen(false);
    setReleasePanelOpen(false);
    setReleaseForce(false);
    setCommitOutcome(null);
    setReleaseSuccess(null);
    resetPrRollupState();
    if (selectedFolderId !== folderId) setInspectDetail(null);
    void loadInspect(folderId);
  }

  async function handleRefreshInspect(): Promise<void> {
    if (!selectedFolderId || inspectLoadingRef.current) return;
    setSyncError('');
    await loadInspect(selectedFolderId);
  }

  async function handleCreateFolder(): Promise<void> {
    if (!selectedProjectId || createFolderBusyRef.current) return;
    setFolderError('');
    setFolderSuccess(null);
    setActionError('');
    const validation = safeRepoBranch(branchInput);
    if (validation) {
      setFolderError(validation);
      return;
    }
    const projectId = selectedProjectId;
    const branch = branchInput;
    createFolderBusyRef.current = true;
    setCreateFolderBusy(true);
    try {
      const raw = (await api.createMultiRepoTaskFolder(projectId, { branch })) as unknown;
      if (!openRef.current) return;
      const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const created = normalizeTaskFolderSummary(record.taskFolder);
      if (!created) throw new Error('创建 Task Folder 响应缺少任务文件夹信息');
      const workspace =
        record.workspace && typeof record.workspace === 'object'
          ? (record.workspace as Record<string, unknown>)
          : {};
      const workspaceId =
        typeof workspace.id === 'string' && workspace.id ? workspace.id : created.workspaceId;
      const workspaceName =
        typeof workspace.name === 'string' && workspace.name.trim()
          ? workspace.name
          : workspaceId || '未命名工作区';

      if (workspaceId) {
        setWorkspaceNames((current) => ({ ...current, [workspaceId]: workspaceName }));
      }
      mergeFolderSummary(created);
      selectedFolderIdRef.current = created.id;
      setSelectedFolderId(created.id);
      setInspectDetail(null);
      setInspectError('');
      setBranchInput('');
      setFolderSuccess({
        branch: created.branch || branch,
        workspaceId,
        workspaceName
      });
      adjustProjectActiveCount(projectId, 1);
      setCommitPanelOpen(false);
      setReleasePanelOpen(false);
      setCommitOutcome(null);
      setReleaseSuccess(null);
      void loadTaskFolders(projectId, {
        preferredFolderId: created.id,
        clear: false
      });
    } catch (err) {
      if (openRef.current) setFolderError(multiRepoErrorText(err));
    } finally {
      createFolderBusyRef.current = false;
      if (openRef.current) setCreateFolderBusy(false);
    }
  }

  function openCommitPanel(): void {
    if (!selectedFolder || selectedReleased || commitBusyRef.current) return;
    setActionError('');
    setSyncError('');
    setReleasePanelOpen(false);
    setDeletePanelOpen(false);
    setReleaseSuccess(null);
    setCommitOutcome(null);
    setCommitMessageError('');
    setCommitMessage(`Multi-repo task: ${selectedFolder.branch || ''}`);
    setCommitPanelOpen(true);
  }

  function closeCommitPanel(): void {
    if (commitBusyRef.current) return;
    setCommitPanelOpen(false);
    setCommitMessageError('');
  }

  async function handleCommit(): Promise<void> {
    if (!selectedFolderId || commitBusyRef.current) return;
    if (selectedReleased) {
      setActionError('该 Task Folder 已释放，不能再次提交（分支仍保留）');
      return;
    }
    const validation = validateCommitMessage(commitMessage);
    if (validation) {
      setCommitMessageError(validation);
      return;
    }

    const folderId = selectedFolderId;
    const projectId = selectedFolder?.projectId || selectedProjectId;
    const body: CommitTaskFolderBody = {
      message: commitMessage.trim(),
      confirm: true
    };
    setCommitMessageError('');
    setActionError('');
    setSyncError('');
    setCommitOutcome(null);
    commitBusyRef.current = true;
    setCommitBusy(true);

    try {
      const raw = (await api.commitMultiRepoTaskFolder(folderId, body)) as unknown;
      if (!openRef.current) return;
      const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const results = normalizeCommitResults(record.results);
      const folder = normalizeTaskFolderSummary(record.taskFolder);
      if (folder) mergeFolderSummary(folder);
      applyInspectPayload(folderId, record.inspect, record.taskFolder);
      setCommitOutcome({ results, partial: false });
      setCommitPanelOpen(false);
      commitBusyRef.current = false;
      setCommitBusy(false);
      if (projectId) void refreshAfterMutation(projectId, folderId);
    } catch (err) {
      if (!openRef.current) return;
      setActionError(multiRepoErrorText(err));
      const results = extractCommitResults(err);
      if (results.length) setCommitOutcome({ results, partial: true });
      const payload = extractErrorPayload(err);
      if (payload) {
        const folder = normalizeTaskFolderSummary(payload.taskFolder);
        if (folder) mergeFolderSummary(folder);
        applyInspectPayload(folderId, payload.inspect, payload.taskFolder);
      }
    } finally {
      commitBusyRef.current = false;
      if (openRef.current) setCommitBusy(false);
    }
  }

  async function handleOpenPrRollup(): Promise<void> {
    if (!selectedFolderId || prRollupLoadingRef.current) return;
    setPrRollupPanelOpen(true);
    setPrConfirmOpen(false);
    setPrCreateError('');
    setPrNotice('');
    setPrOutcome(null);
    await loadPrRollup(selectedFolderId);
  }

  async function handleRefreshPrRollup(): Promise<void> {
    if (!selectedFolderId || prRollupLoadingRef.current) return;
    setPrCreateError('');
    await loadPrRollup(selectedFolderId);
  }

  function openPrCreateConfirm(): void {
    if (!prRollup || prRollup.summary.createable <= 0 || selectedReleased) return;
    if (prCreateBusyRef.current) return;
    setPrCreateError('');
    setPrNotice('');
    setPrConfirmOpen(true);
  }

  function closePrCreateConfirm(): void {
    if (prCreateBusyRef.current) return;
    setPrConfirmOpen(false);
    setPrCreateError('');
  }

  async function handleCreatePrRollup(): Promise<void> {
    if (!selectedFolderId || prCreateBusyRef.current) return;
    if (selectedReleased) {
      setPrCreateError('该 Task Folder 已释放，仅可查看历史 PR Rollup，不能创建 PR');
      return;
    }
    const folderId = selectedFolderId;
    const body: CreateMultiRepoPrRollupBody = { confirm: true };
    prCreateBusyRef.current = true;
    setPrCreateBusy(true);
    setPrCreateError('');
    setPrNotice('');
    setPrOutcome(null);

    try {
      const raw = (await api.createMultiRepoPrRollup(folderId, body)) as unknown;
      if (!openRef.current || selectedFolderIdRef.current !== folderId) return;
      const normalized = normalizeCreatePrRollupResult(raw);
      if (!normalized) {
        throw new Error('PR Rollup 响应缺少逐仓结果');
      }
      const created = normalized.results.filter((row) => row.status === 'created').length;
      const existing = normalized.results.filter((row) => row.status === 'existing').length;
      const skipped = normalized.results.filter((row) => row.status === 'skipped').length;
      setPrRollup(normalized.rollup);
      setPrOutcome({ results: normalized.results, partial: false });
      setPrConfirmOpen(false);
      setPrNotice(`PR Rollup 完成：新建 ${created}，已有 ${existing}，跳过 ${skipped}`);
    } catch (err) {
      if (!openRef.current || selectedFolderIdRef.current !== folderId) return;
      const results = extractPrRollupResults(err);
      if (results.length) setPrOutcome({ results, partial: true });
      const payload = extractErrorPayload(err);
      const nextRollup = payload ? normalizeMultiRepoPrRollup(payload.rollup) : null;
      if (nextRollup) setPrRollup(nextRollup);
      setPrConfirmOpen(false);
      setPrCreateError(multiRepoErrorText(err));
    } finally {
      prCreateBusyRef.current = false;
      if (openRef.current) setPrCreateBusy(false);
    }
  }

  function openReleasePanel(): void {
    if (!selectedFolder || selectedReleased || releaseBusyRef.current) return;
    setActionError('');
    setSyncError('');
    setCommitPanelOpen(false);
    setDeletePanelOpen(false);
    setReleaseSuccess(null);
    setCommitOutcome(null);
    setReleaseForce(false);
    setReleasePanelOpen(true);
  }

  function closeReleasePanel(): void {
    if (releaseBusyRef.current) return;
    setReleasePanelOpen(false);
    setReleaseForce(false);
  }

  async function handleRelease(): Promise<void> {
    if (!selectedFolderId || releaseBusyRef.current) return;
    if (selectedReleased) {
      setActionError('该 Task Folder 已释放，无需重复释放；分支仍保留');
      return;
    }
    const folderId = selectedFolderId;
    const projectId = selectedFolder?.projectId || selectedProjectId;
    const wasActive = !selectedReleased;
    const body: ReleaseTaskFolderBody = {
      confirm: true,
      ...(releaseForce ? { force: true } : {})
    };
    setActionError('');
    setSyncError('');
    setReleaseSuccess(null);
    releaseBusyRef.current = true;
    setReleaseBusy(true);

    try {
      const raw = (await api.releaseMultiRepoTaskFolder(folderId, body)) as unknown;
      if (!openRef.current) return;
      const fallback =
        taskFoldersRef.current.find((folder) => folder.id === folderId) || selectedFolder || null;
      const result = normalizeReleaseResult(raw, fallback);
      if (!result || !result.released) {
        setActionError('释放响应缺少 released 确认，请刷新后核实状态');
        return;
      }
      const releasedFolder: TaskFolderSummary = {
        ...result.taskFolder,
        status: isReleasedStatus(result.taskFolder.status) ? result.taskFolder.status : 'released'
      };
      mergeFolderSummary(releasedFolder);
      setInspectDetail((current) =>
        current && current.taskFolder.id === folderId
          ? { ...current, taskFolder: { ...current.taskFolder, ...releasedFolder } }
          : current
      );
      if (wasActive) adjustProjectActiveCount(projectId, -1);
      setReleasePanelOpen(false);
      setReleaseForce(false);
      setReleaseSuccess({ residual: Boolean(result.residual) });
      releaseBusyRef.current = false;
      setReleaseBusy(false);
      if (projectId) void refreshAfterMutation(projectId, folderId);
    } catch (err) {
      if (openRef.current) setActionError(multiRepoErrorText(err));
    } finally {
      releaseBusyRef.current = false;
      if (openRef.current) setReleaseBusy(false);
    }
  }

  function openDeletePanel(): void {
    if (!selectedProject || deleteBusyRef.current) return;
    setActionError('');
    setSyncError('');
    setDeletedNotice('');
    setCommitPanelOpen(false);
    setReleasePanelOpen(false);
    setDeletePanelOpen(true);
  }

  function closeDeletePanel(): void {
    if (deleteBusyRef.current) return;
    setDeletePanelOpen(false);
  }

  async function handleDeleteProject(): Promise<void> {
    if (!selectedProject || deleteBusyRef.current) return;
    const project = selectedProject;
    setActionError('');
    setSyncError('');
    setDeletedNotice('');
    deleteBusyRef.current = true;
    setDeleteBusy(true);

    try {
      await api.deleteMultiRepoProject(project.id);
      if (!openRef.current) return;
      setProjects((current) => current.filter((item) => item.id !== project.id));
      selectedProjectIdRef.current = '';
      setSelectedProjectId('');
      clearFolderSelection();
      setDeletePanelOpen(false);
      setFolderError('');
      setFolderSuccess(null);
      setCommitPanelOpen(false);
      setReleasePanelOpen(false);
      setDeletedNotice(`已删除多仓项目“${project.name}”记录，不会删除磁盘文件`);
      deleteBusyRef.current = false;
      setDeleteBusy(false);
      void loadProjects({ silent: true, clearSelection: true, loadFolders: false });
    } catch (err) {
      if (openRef.current) setActionError(multiRepoErrorText(err));
    } finally {
      deleteBusyRef.current = false;
      if (openRef.current) setDeleteBusy(false);
    }
  }

  if (!open) return null;

  const inspect = inspectDetail?.inspect || null;
  const summary = summarizeInspect(inspect);
  const inspectPath = inspectDetail?.taskFolder.path || selectedFolder?.path || inspect?.path || '';
  const inspectBranch =
    inspectDetail?.taskFolder.branch || selectedFolder?.branch || inspect?.branch || '';
  const inspectSummaryText = !inspect
    ? '等待检查'
    : inspect.clean
      ? '干净'
      : summary.dirty > 0
        ? `有未提交改动（${summary.dirty}）`
        : summary.missing > 0
          ? `缺失成员（${summary.missing}）`
          : '需要检查';

  return (
    <Modal
      open
      onClose={onClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={closeButtonRef}
      overlayClassName="ao-multi-overlay"
      dialogClassName="ao-multi-modal"
      overlayTestId="multi-repo-overlay"
      testId="multi-repo-modal"
      ariaBusy={modalBusy}
    >
      <header className="ao-multi-header">
        <div className="ao-multi-header-copy">
          <h2 id={titleId}>多仓 Task Folder</h2>
          <p id={descriptionId}>扫描父目录创建多仓项目，检查并统一提交或安全释放 Task Folder。</p>
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          className="ao-multi-close"
          aria-label="关闭多仓 Task Folder 面板"
          title="关闭多仓 Task Folder 面板"
          data-testid="multi-repo-close"
          onClick={onClose}
        >
          ×
        </button>
      </header>

      <div className="ao-multi-body">
        {actionError ? (
          <div
            className="ao-multi-alert ao-multi-global-alert"
            data-testid="multi-repo-action-error"
            role="alert"
          >
            {actionError}
          </div>
        ) : null}
        {syncError ? (
          <div
            className="ao-multi-alert ao-multi-global-alert"
            data-testid="multi-repo-sync-error"
            role="alert"
          >
            {syncError}
          </div>
        ) : null}
        {deletedNotice ? (
          <div
            className="ao-multi-notice ao-multi-global-alert"
            data-testid="multi-repo-project-deleted"
            role="status"
          >
            {deletedNotice}
          </div>
        ) : null}

        <div className="ao-multi-layout">
          <div className="ao-multi-pane ao-multi-project-pane">
            <section className="ao-multi-section" aria-labelledby={`${baseId}-scan-title`}>
              <div className="ao-multi-section-head">
                <h3 id={`${baseId}-scan-title`}>扫描并创建多仓项目</h3>
              </div>
              <div className="ao-multi-scan-row">
                <div className="ao-multi-field">
                  <label htmlFor={rootInputId}>多仓父目录绝对路径</label>
                  <input
                    id={rootInputId}
                    data-testid="multi-repo-root-input"
                    type="text"
                    value={scanRoot}
                    placeholder="/absolute/workspace-parent"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={scanBusy}
                    aria-invalid={scanError ? true : undefined}
                    aria-describedby={scanError ? `${baseId}-scan-error` : undefined}
                    onChange={(event) => handleRootChange(event.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="ao-multi-button ao-multi-button-primary"
                  data-testid="multi-repo-scan"
                  disabled={scanBusy}
                  aria-busy={scanBusy || undefined}
                  onClick={() => void handleScan()}
                >
                  {scanBusy ? '扫描中…' : '扫描父目录'}
                </button>
              </div>

              {scanError ? (
                <div
                  id={`${baseId}-scan-error`}
                  className="ao-multi-alert"
                  data-testid="multi-repo-scan-error"
                  role="alert"
                >
                  {scanError}
                </div>
              ) : null}
              {scanNotice ? (
                <div className="ao-multi-notice" data-testid="multi-repo-scan-status" role="status">
                  {scanNotice}
                </div>
              ) : null}

              {scanMembers.length ? (
                <div className="ao-multi-create-form">
                  <fieldset className="ao-multi-fieldset">
                    <legend>项目成员</legend>
                    <div className="ao-multi-member-options">
                      {scanMembers.map((member, index) => {
                        const checkboxId = `${baseId}-member-${index}`;
                        const baseBranchId = `${baseId}-member-base-${index}`;
                        const isGit = member.kind === 'git';
                        const checked = Boolean(selectedMembers[member.name]);
                        return (
                          <div
                            key={member.name}
                            className="ao-multi-member-option"
                            data-testid="multi-repo-member-option"
                            data-member-name={member.name}
                          >
                            <div className="ao-multi-member-option-head">
                              <label htmlFor={checkboxId} className="ao-multi-member-check-target">
                                <input
                                  id={checkboxId}
                                  type="checkbox"
                                  checked={checked}
                                  disabled={createProjectBusy}
                                  aria-label={`选择成员 ${member.name}`}
                                  onChange={(event) =>
                                    setSelectedMembers((current) => ({
                                      ...current,
                                      [member.name]: event.target.checked
                                    }))
                                  }
                                />
                                <span className="ao-multi-member-name">{member.name}</span>
                              </label>
                              <span className="ao-multi-badge">{isGit ? 'Git' : '目录'}</span>
                              {isGit && member.remote ? (
                                <span className="ao-multi-remote" title={member.remote}>
                                  remote: {member.remote}
                                </span>
                              ) : null}
                            </div>
                            {isGit ? (
                              <div className="ao-multi-base-field">
                                <label htmlFor={baseBranchId}>基线分支（可选）</label>
                                <input
                                  id={baseBranchId}
                                  data-testid={`multi-repo-base-branch-${member.name}`}
                                  type="text"
                                  value={baseBranches[member.name] || ''}
                                  placeholder="使用当前分支"
                                  maxLength={120}
                                  disabled={createProjectBusy}
                                  autoComplete="off"
                                  spellCheck={false}
                                  onChange={(event) =>
                                    setBaseBranches((current) => ({
                                      ...current,
                                      [member.name]: event.target.value
                                    }))
                                  }
                                />
                              </div>
                            ) : (
                              <p className="ao-multi-hint">
                                非 Git 成员将通过符号链接接入 Task Folder。
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </fieldset>

                  <div className="ao-multi-field">
                    <label htmlFor={projectNameId}>项目名称（可选）</label>
                    <input
                      id={projectNameId}
                      data-testid="multi-repo-project-name"
                      type="text"
                      value={projectName}
                      placeholder="默认使用父目录名称"
                      maxLength={80}
                      disabled={createProjectBusy}
                      autoComplete="off"
                      onChange={(event) => {
                        setProjectName(event.target.value);
                        setProjectError('');
                      }}
                    />
                  </div>

                  {projectError ? (
                    <div
                      className="ao-multi-alert"
                      data-testid="multi-repo-project-error"
                      role="alert"
                    >
                      {projectError}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    className="ao-multi-button ao-multi-button-primary ao-multi-button-block"
                    data-testid="multi-repo-create-project"
                    disabled={createProjectBusy}
                    aria-busy={createProjectBusy || undefined}
                    onClick={() => void handleCreateProject()}
                  >
                    {createProjectBusy ? '创建中…' : '创建多仓项目'}
                  </button>
                </div>
              ) : null}

              {projectSuccess ? (
                <div
                  className="ao-multi-notice"
                  data-testid="multi-repo-project-success"
                  role="status"
                >
                  {projectSuccess}
                </div>
              ) : null}
            </section>

            <section className="ao-multi-section" aria-labelledby={`${baseId}-projects-title`}>
              <div className="ao-multi-section-head">
                <h3 id={`${baseId}-projects-title`}>多仓项目</h3>
                <span className="ao-multi-summary">
                  {projects.length ? `${projects.length} 个项目` : ''}
                </span>
              </div>

              {projectsError ? (
                <div className="ao-multi-alert" data-testid="multi-repo-error" role="alert">
                  <p>{projectsError}</p>
                  <button
                    type="button"
                    className="ao-multi-button ao-multi-button-secondary ao-multi-button-small"
                    data-testid="multi-repo-retry"
                    disabled={projectsLoading}
                    aria-busy={projectsLoading || undefined}
                    onClick={() => void loadProjects()}
                  >
                    {projectsLoading ? '重试中…' : '重试'}
                  </button>
                </div>
              ) : null}

              {showProjectsLoading ? (
                <div
                  className="ao-multi-state"
                  data-testid="multi-repo-projects-loading"
                  role="status"
                  aria-busy="true"
                >
                  正在加载多仓项目…
                </div>
              ) : null}

              {!showProjectsLoading && !projectsError && projects.length === 0 ? (
                <div className="ao-multi-state" data-testid="multi-repo-projects-empty">
                  <span className="ao-empty-star" aria-hidden="true">
                    ✦
                  </span>
                  <span>暂无多仓项目，输入父目录扫描创建</span>
                </div>
              ) : null}

              {projects.length ? (
                <div
                  className="ao-multi-project-list"
                  data-testid="multi-repo-project-list"
                  role="group"
                  aria-label="多仓项目列表"
                >
                  {projects.map((project) => {
                    const selected = project.id === selectedProjectId;
                    return (
                      <button
                        key={project.id}
                        type="button"
                        className={`ao-multi-project-item${selected ? ' is-active' : ''}`}
                        data-testid="multi-repo-project-item"
                        data-project-id={project.id}
                        aria-pressed={selected}
                        aria-current={selected ? 'true' : undefined}
                        onClick={() => selectProject(project.id)}
                      >
                        <span className="ao-multi-item-title">{project.name}</span>
                        <span className="ao-multi-item-path" title={project.root}>
                          {project.root || '—'}
                        </span>
                        <span className="ao-multi-item-meta">
                          {project.members.length} 个成员 · 使用中 {project.activeTaskFolderCount}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </section>

            {selectedProject ? (
              <section
                className="ao-multi-section"
                data-testid="multi-repo-project-detail"
                aria-labelledby={`${baseId}-project-detail-title`}
              >
                <div className="ao-multi-section-head">
                  <h3 id={`${baseId}-project-detail-title`}>{selectedProject.name}</h3>
                  <button
                    type="button"
                    className="ao-multi-button ao-multi-button-danger ao-multi-button-small"
                    data-testid="multi-repo-delete-project"
                    disabled={deleteBusy}
                    aria-busy={deleteBusy || undefined}
                    onClick={openDeletePanel}
                  >
                    删除项目
                  </button>
                </div>

                <dl className="ao-multi-meta-grid">
                  <div className="ao-multi-meta-wide">
                    <dt>根目录</dt>
                    <dd title={selectedProject.root}>{selectedProject.root || '—'}</dd>
                  </div>
                  <div>
                    <dt>成员</dt>
                    <dd>{selectedProject.members.length}</dd>
                  </div>
                  <div>
                    <dt>使用中的 Task Folder</dt>
                    <dd>{selectedProject.activeTaskFolderCount}</dd>
                  </div>
                </dl>

                <div>
                  <h4 className="ao-multi-subheading">项目成员</h4>
                  {selectedProject.members.length ? (
                    <ul className="ao-multi-member-summary" aria-label="项目成员">
                      {selectedProject.members.map((member) => (
                        <li key={member.name} data-member-name={member.name}>
                          <div className="ao-multi-member-summary-head">
                            <strong>{member.name}</strong>
                            <span className="ao-multi-badge">
                              {member.kind === 'git' ? 'Git' : '目录'}
                            </span>
                          </div>
                          {member.kind === 'git' ? (
                            <span className="ao-multi-member-summary-meta">
                              基线分支：{member.baseBranch || '当前分支'}
                              {member.remote ? ` · remote：${member.remote}` : ' · 无 remote'}
                            </span>
                          ) : (
                            <span className="ao-multi-member-summary-meta">
                              符号链接接入，不复制文件
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ao-multi-hint">该项目没有可显示的成员信息。</p>
                  )}
                </div>

                {deletePanelOpen ? (
                  <div
                    className="ao-multi-confirm ao-multi-delete-confirm"
                    data-testid="multi-repo-delete-panel"
                  >
                    <p>
                      仅删除多仓项目配置记录，不会删除任何源目录、磁盘文件或已释放的 Task Folder
                      历史。
                    </p>
                    <div className="ao-multi-actions">
                      <button
                        type="button"
                        className="ao-multi-button ao-multi-button-danger"
                        data-testid="multi-repo-delete-confirm"
                        disabled={deleteBusy}
                        aria-busy={deleteBusy || undefined}
                        onClick={() => void handleDeleteProject()}
                      >
                        {deleteBusy ? '删除中…' : '确认删除项目'}
                      </button>
                      <button
                        type="button"
                        className="ao-multi-button ao-multi-button-secondary"
                        data-testid="multi-repo-delete-cancel"
                        disabled={deleteBusy}
                        onClick={closeDeletePanel}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="ao-multi-create-folder">
                  <div className="ao-multi-field">
                    <label htmlFor={branchInputId}>Task Folder 分支</label>
                    <input
                      id={branchInputId}
                      data-testid="multi-repo-branch-input"
                      type="text"
                      value={branchInput}
                      placeholder="feature/multi-task"
                      maxLength={120}
                      disabled={createFolderBusy}
                      aria-invalid={folderError ? true : undefined}
                      aria-describedby={folderError ? `${baseId}-folder-error` : undefined}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => {
                        setBranchInput(event.target.value);
                        setFolderError('');
                        setFolderSuccess(null);
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    className="ao-multi-button ao-multi-button-primary"
                    data-testid="multi-repo-create-folder"
                    disabled={createFolderBusy}
                    aria-busy={createFolderBusy || undefined}
                    onClick={() => void handleCreateFolder()}
                  >
                    {createFolderBusy ? '创建中…' : '创建 Task Folder'}
                  </button>
                </div>

                {folderError ? (
                  <div
                    id={`${baseId}-folder-error`}
                    className="ao-multi-alert"
                    data-testid="multi-repo-folder-error"
                    role="alert"
                  >
                    {folderError}
                  </div>
                ) : null}

                {folderSuccess ? (
                  <div
                    className="ao-multi-notice"
                    data-testid="multi-repo-folder-success"
                    data-workspace-id={folderSuccess.workspaceId}
                    data-branch={folderSuccess.branch}
                    role="status"
                  >
                    <strong>已创建分支 {folderSuccess.branch} 的 Task Folder。</strong>
                    <p>已注册为文件夹项目：{folderSuccess.workspaceName}，可在新建运行中选择。</p>
                    {folderSuccess.workspaceId ? <code>{folderSuccess.workspaceId}</code> : null}
                  </div>
                ) : null}

                <div className="ao-multi-subsection">
                  <div className="ao-multi-section-head">
                    <h4 className="ao-multi-subheading">Task Folders</h4>
                    {foldersLoading ? (
                      <span className="ao-multi-summary" role="status" aria-busy="true">
                        正在刷新…
                      </span>
                    ) : null}
                  </div>

                  {foldersError ? (
                    <div
                      className="ao-multi-alert"
                      data-testid="multi-repo-folders-error"
                      role="alert"
                    >
                      <p>{foldersError}</p>
                      <button
                        type="button"
                        className="ao-multi-button ao-multi-button-secondary ao-multi-button-small"
                        data-testid="multi-repo-folders-retry"
                        disabled={foldersLoading}
                        onClick={() => void loadTaskFolders(selectedProject.id, { clear: false })}
                      >
                        重试
                      </button>
                    </div>
                  ) : null}

                  {foldersLoading && taskFolders.length === 0 && !foldersError ? (
                    <div
                      className="ao-multi-state"
                      data-testid="multi-repo-task-folders-loading"
                      role="status"
                      aria-busy="true"
                    >
                      正在加载 Task Folder…
                    </div>
                  ) : null}

                  {!foldersLoading && !foldersError && taskFolders.length === 0 ? (
                    <div className="ao-multi-state" data-testid="multi-repo-task-folders-empty">
                      <span className="ao-empty-star" aria-hidden="true">
                        ✦
                      </span>
                      <span>暂无 Task Folder，输入分支名创建第一个</span>
                    </div>
                  ) : null}

                  {taskFolders.length ? (
                    <div
                      className="ao-multi-folder-list"
                      data-testid="multi-repo-task-folder-list"
                      role="group"
                      aria-label="Task Folder 列表"
                    >
                      {taskFolders.map((folder) => {
                        const selected = folder.id === selectedFolderId;
                        const released = isReleasedStatus(folder.status);
                        return (
                          <button
                            key={folder.id}
                            type="button"
                            className={`ao-multi-folder-item${selected ? ' is-active' : ''}${
                              released ? ' is-released' : ''
                            }`}
                            data-testid="multi-repo-task-folder-item"
                            data-folder-id={folder.id}
                            aria-pressed={selected}
                            aria-current={selected ? 'true' : undefined}
                            onClick={() => selectFolder(folder.id)}
                          >
                            <span className="ao-multi-folder-head">
                              <span className="ao-multi-item-title">
                                {folder.branch || '未命名分支'}
                              </span>
                              <span
                                className={`ao-multi-badge ${released ? 'is-muted' : 'is-success'}`}
                              >
                                {released ? '已释放' : '使用中'}
                              </span>
                            </span>
                            <span className="ao-multi-folder-path" title={folder.path}>
                              {folder.path || '—'}
                            </span>
                            <span className="ao-multi-item-meta">
                              workspaceId：{folder.workspaceId || '—'} · 创建于{' '}
                              {formatTime(folder.createdAt) || '—'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              </section>
            ) : null}
          </div>

          <div className="ao-multi-pane ao-multi-inspect-pane">
            <section
              className="ao-multi-section ao-multi-inspect-section"
              data-testid="multi-repo-inspect"
              aria-labelledby={`${baseId}-inspect-title`}
            >
              <div className="ao-multi-section-head">
                <h3 id={`${baseId}-inspect-title`}>Task Folder 检查与操作</h3>
              </div>

              {!selectedFolder ? (
                <div className="ao-multi-state">
                  <span className="ao-empty-star" aria-hidden="true">
                    ✦
                  </span>
                  <span>选择一个 Task Folder 查看成员状态与操作。</span>
                </div>
              ) : (
                <>
                  <div className="ao-multi-inspect-head">
                    <div className="ao-multi-inspect-title">
                      <h4>{inspectBranch || '未命名分支'}</h4>
                      <div className="ao-multi-badges">
                        <span
                          className={`ao-multi-badge ${
                            inspect?.clean ? 'is-success' : 'is-warning'
                          }`}
                          data-testid="multi-repo-inspect-summary"
                        >
                          {inspectSummaryText}
                        </span>
                        {inspect && summary.missing > 0 && summary.dirty > 0 ? (
                          <span className="ao-multi-badge is-danger">缺失 {summary.missing}</span>
                        ) : null}
                        {inspect && summary.ahead > 0 ? (
                          <span className="ao-multi-badge is-warning">
                            领先 {summary.ahead} 个成员
                          </span>
                        ) : null}
                        <span
                          className={`ao-multi-badge ${
                            selectedReleased ? 'is-muted' : 'is-success'
                          }`}
                        >
                          {selectedReleased ? '已释放' : '使用中'}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="ao-multi-button ao-multi-button-secondary ao-multi-button-small"
                      data-testid="multi-repo-refresh"
                      disabled={inspectLoading}
                      aria-busy={inspectLoading || undefined}
                      onClick={() => void handleRefreshInspect()}
                    >
                      {inspectLoading ? '刷新中…' : '刷新'}
                    </button>
                  </div>

                  <dl className="ao-multi-meta-grid">
                    <div className="ao-multi-meta-wide">
                      <dt>路径</dt>
                      <dd title={inspectPath}>{inspectPath || '—'}</dd>
                    </div>
                    <div className="ao-multi-meta-wide">
                      <dt>工作区</dt>
                      <dd>
                        {selectedWorkspaceName ? `${selectedWorkspaceName} · ` : ''}
                        <code>{selectedFolder.workspaceId || '—'}</code>
                      </dd>
                    </div>
                  </dl>

                  {selectedReleased ? (
                    <div
                      className="ao-multi-hint-box"
                      data-testid="multi-repo-released-hint"
                      role="status"
                    >
                      该 Task Folder 已释放，仅可查看历史检查结果；提交与释放操作已禁用。
                    </div>
                  ) : null}

                  <div className="ao-multi-actions">
                    <button
                      type="button"
                      className="ao-multi-button ao-multi-button-primary"
                      data-testid="multi-repo-commit"
                      disabled={selectedReleased || commitBusy || releaseBusy || !selectedFolder}
                      aria-busy={commitBusy || undefined}
                      onClick={openCommitPanel}
                    >
                      提交全部
                    </button>
                    <button
                      type="button"
                      className="ao-multi-button ao-multi-button-danger"
                      data-testid="multi-repo-release"
                      disabled={selectedReleased || commitBusy || releaseBusy || !selectedFolder}
                      aria-busy={releaseBusy || undefined}
                      onClick={openReleasePanel}
                    >
                      释放 Task Folder
                    </button>
                    <button
                      type="button"
                      className="ao-multi-button ao-multi-button-secondary"
                      data-testid="multi-repo-pr-rollup"
                      disabled={
                        commitBusy ||
                        releaseBusy ||
                        prRollupLoading ||
                        prCreateBusy ||
                        !selectedFolder
                      }
                      aria-busy={prRollupLoading || undefined}
                      onClick={() => void handleOpenPrRollup()}
                    >
                      {prRollupLoading ? '汇总中…' : '查看 PR Rollup'}
                    </button>
                  </div>

                  {prRollupPanelOpen || prRollupLoading ? (
                    <div className="ao-multi-pr-rollup" data-testid="multi-repo-pr-rollup-panel">
                      <div className="ao-multi-result-head">
                        <h4>PR Rollup</h4>
                        <button
                          type="button"
                          className="ao-multi-button ao-multi-button-secondary ao-multi-button-small"
                          data-testid="multi-repo-pr-rollup-refresh"
                          disabled={prRollupLoading || prCreateBusy}
                          aria-busy={prRollupLoading || undefined}
                          onClick={() => void handleRefreshPrRollup()}
                        >
                          {prRollupLoading ? '刷新中…' : '刷新汇总'}
                        </button>
                      </div>

                      {prRollupError ? (
                        <div
                          className="ao-multi-alert"
                          data-testid="multi-repo-pr-rollup-error"
                          role="alert"
                        >
                          <p>{prRollupError}</p>
                          <button
                            type="button"
                            className="ao-multi-button ao-multi-button-secondary ao-multi-button-small"
                            data-testid="multi-repo-pr-rollup-retry"
                            disabled={prRollupLoading}
                            onClick={() => void handleRefreshPrRollup()}
                          >
                            重试
                          </button>
                        </div>
                      ) : null}

                      {prRollupLoading && !prRollup ? (
                        <div
                          className="ao-multi-state"
                          data-testid="multi-repo-pr-rollup-loading"
                          role="status"
                          aria-busy="true"
                        >
                          正在检查各仓分支、远端与变更统计…
                        </div>
                      ) : null}

                      {prRollup ? (
                        <>
                          <div
                            className="ao-multi-pr-summary"
                            data-testid="multi-repo-pr-rollup-summary"
                          >
                            <span className="ao-multi-badge is-success">
                              可创建 {prRollup.summary.createable}
                            </span>
                            <span className="ao-multi-badge is-success">
                              已有 PR {prRollup.summary.existing}
                            </span>
                            <span className="ao-multi-badge is-warning">
                              暂不可创建 {prRollup.summary.blocked}
                            </span>
                            <span className="ao-multi-badge is-muted">
                              未提交 {prRollup.summary.dirty}
                            </span>
                            <span className="ao-multi-badge is-muted">
                              提交 {prRollup.summary.commits}
                            </span>
                          </div>
                          {prRollup.lastRollup && !prOutcome ? (
                            <p className="ao-multi-pr-meta" data-testid="multi-repo-pr-last-rollup">
                              最近记录：
                              {formatTime(
                                prRollup.lastRollup.completedAt || prRollup.lastRollup.createdAt
                              ) || '—'}
                              {' · '}
                              {rollupLastRecordSummary(prRollup.lastRollup.results)}
                            </p>
                          ) : null}

                          <div className="ao-multi-pr-members">
                            {prRollup.members.map((member) => {
                              const link = safePrUrl(member.prUrl);
                              const commitCount = member.commits.length;
                              const reason = member.createable
                                ? '满足创建条件，确认后将调用 gh pr create'
                                : rollupReasonLabel(member.reason);
                              return (
                                <article
                                  key={member.name}
                                  className="ao-multi-pr-member"
                                  data-testid="multi-repo-pr-rollup-member"
                                  data-member-name={member.name}
                                >
                                  <div className="ao-multi-inspect-member-head">
                                    <strong className="ao-multi-inspect-member-name">
                                      {member.name}
                                    </strong>
                                    <span className="ao-multi-badge">
                                      {member.kind === 'git' ? 'Git' : '目录'}
                                    </span>
                                    <span
                                      className={`ao-multi-badge ${prStateTone(member.prState)}`}
                                    >
                                      {prStateLabel(member.prState)}
                                    </span>
                                    {member.head ? (
                                      <code
                                        className="ao-multi-head"
                                        title={`HEAD ${member.headSha}`}
                                      >
                                        {member.head}
                                      </code>
                                    ) : null}
                                  </div>
                                  {member.kind === 'git' ? (
                                    <>
                                      <p className="ao-multi-pr-meta">
                                        分支：{member.branch || '—'} · 领先 {member.ahead} 个提交
                                        {commitCount
                                          ? ` · 显示 ${commitCount} 条提交`
                                          : ' · 无新提交'}
                                      </p>
                                      <p className="ao-multi-pr-meta">
                                        变更：{member.changes.files} 个文件，+
                                        {member.changes.additions} / -{member.changes.deletions}
                                        {member.changes.binary > 0
                                          ? ` · 二进制 ${member.changes.binary}`
                                          : ''}
                                        {' · '}
                                        {member.remoteStatus === 'present' &&
                                        !member.remoteMatchesHead
                                          ? '远端分支与本地 HEAD 不一致'
                                          : remoteStatusLabel(member.remoteStatus)}
                                      </p>
                                      {member.dirtyFiles.length ? (
                                        <p className="ao-multi-dirty-files">
                                          未提交：{member.dirtyFiles.join('、')}
                                        </p>
                                      ) : null}
                                      {reason ? (
                                        <p className="ao-multi-pr-reason">{reason}</p>
                                      ) : null}
                                    </>
                                  ) : (
                                    <p className="ao-multi-pr-reason">{reason}</p>
                                  )}
                                  {link ? (
                                    <a
                                      className="ao-multi-pr-link"
                                      data-testid="multi-repo-pr-link"
                                      href={link}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                    >
                                      查看 PR
                                    </a>
                                  ) : null}
                                </article>
                              );
                            })}
                          </div>

                          {selectedReleased ? (
                            <p className="ao-multi-hint">
                              已释放的 Task Folder 仅展示汇总与历史记录，不能创建新 PR。
                            </p>
                          ) : (
                            <div className="ao-multi-pr-actions">
                              <button
                                type="button"
                                className="ao-multi-button ao-multi-button-primary"
                                data-testid="multi-repo-pr-create"
                                disabled={
                                  prRollup.summary.createable <= 0 ||
                                  prRollupLoading ||
                                  prCreateBusy
                                }
                                aria-busy={prCreateBusy || undefined}
                                onClick={openPrCreateConfirm}
                              >
                                {prCreateBusy
                                  ? '创建中…'
                                  : `创建 PR（${prRollup.summary.createable}）`}
                              </button>
                              {prRollup.summary.createable <= 0 ? (
                                <span className="ao-multi-hint">
                                  当前没有可创建的仓库；可处理未提交改动或先推送分支。
                                </span>
                              ) : null}
                            </div>
                          )}
                        </>
                      ) : null}

                      {prNotice ? (
                        <div
                          className="ao-multi-notice"
                          data-testid="multi-repo-pr-notice"
                          role="status"
                        >
                          {prNotice}
                        </div>
                      ) : null}

                      {prCreateError ? (
                        <div
                          className="ao-multi-alert"
                          data-testid="multi-repo-pr-create-error"
                          role="alert"
                        >
                          {prCreateError}
                        </div>
                      ) : null}

                      {prConfirmOpen && prRollup && !selectedReleased ? (
                        <div className="ao-multi-confirm" data-testid="multi-repo-pr-confirm-panel">
                          <h4>确认创建多仓 PR</h4>
                          <p>
                            将对 {prRollup.summary.createable} 个满足条件的 Git 仓库调用{' '}
                            <code>gh pr create</code>。不会自动 push、merge 或改写 Git
                            历史；分支必须已在远端，仓库 hooks 不会被执行。
                          </p>
                          <div className="ao-multi-actions">
                            <button
                              type="button"
                              className="ao-multi-button ao-multi-button-primary"
                              data-testid="multi-repo-pr-confirm"
                              disabled={prCreateBusy}
                              aria-busy={prCreateBusy || undefined}
                              onClick={() => void handleCreatePrRollup()}
                            >
                              {prCreateBusy ? '创建中…' : '确认创建 PR'}
                            </button>
                            <button
                              type="button"
                              className="ao-multi-button ao-multi-button-secondary"
                              data-testid="multi-repo-pr-cancel"
                              disabled={prCreateBusy}
                              onClick={closePrCreateConfirm}
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {prOutcome ? (
                        <div
                          className="ao-multi-result"
                          data-testid="multi-repo-pr-results"
                          role="status"
                        >
                          <div className="ao-multi-result-head">
                            <h4>{prOutcome.partial ? '部分创建结果' : 'PR 创建结果'}</h4>
                            {prOutcome.partial ? (
                              <span className="ao-multi-badge is-warning">部分失败</span>
                            ) : null}
                          </div>
                          {prOutcome.partial ? (
                            <p className="ao-multi-inline-error">
                              已成功或已存在的 PR 不会重复创建；请处理失败仓库后重试。
                            </p>
                          ) : null}
                          {prOutcome.results.length ? (
                            <ul className="ao-multi-result-list">
                              {prOutcome.results.map((result, index) => {
                                const link = safePrUrl(result.prUrl);
                                return (
                                  <li
                                    key={`${result.name}-${index}`}
                                    data-member-name={result.name}
                                    data-status={result.status}
                                  >
                                    <strong>{result.name}</strong>
                                    <span>{rollupResultLabel(result.status)}</span>
                                    {result.reason ? (
                                      <span>{rollupReasonLabel(result.reason)}</span>
                                    ) : null}
                                    {result.error ? (
                                      <span className="ao-multi-inline-error">{result.error}</span>
                                    ) : null}
                                    {link ? (
                                      <a
                                        className="ao-multi-pr-link"
                                        data-testid="multi-repo-pr-link"
                                        href={link}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                      >
                                        查看 PR
                                      </a>
                                    ) : null}
                                  </li>
                                );
                              })}
                            </ul>
                          ) : (
                            <p className="ao-multi-hint">没有返回逐仓 PR 结果。</p>
                          )}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {commitPanelOpen && !selectedReleased ? (
                    <div className="ao-multi-confirm" data-testid="multi-repo-commit-panel">
                      <h4>确认提交全部改动</h4>
                      <p>
                        将在所有有未提交改动的 Git 成员仓库中执行{' '}
                        <code>git add -A &amp;&amp; git commit</code>；非 Git 成员跳过；仓库需已配置
                        git 身份。
                      </p>
                      <div className="ao-multi-field">
                        <label htmlFor={commitMessageId}>提交消息</label>
                        <input
                          id={commitMessageId}
                          data-testid="multi-repo-commit-message"
                          type="text"
                          value={commitMessage}
                          maxLength={500}
                          disabled={commitBusy}
                          aria-invalid={commitMessageError ? true : undefined}
                          aria-describedby={commitMessageError ? commitMessageErrorId : undefined}
                          onChange={(event) => {
                            setCommitMessage(event.target.value);
                            setCommitMessageError('');
                          }}
                        />
                        <span className="ao-multi-char-count">{commitMessage.length} / 500</span>
                      </div>
                      {commitMessageError ? (
                        <p
                          id={commitMessageErrorId}
                          className="ao-multi-inline-error"
                          data-testid="multi-repo-commit-message-error"
                          role="alert"
                        >
                          {commitMessageError}
                        </p>
                      ) : null}
                      <div className="ao-multi-actions">
                        <button
                          type="button"
                          className="ao-multi-button ao-multi-button-primary"
                          data-testid="multi-repo-commit-confirm"
                          disabled={commitBusy}
                          aria-busy={commitBusy || undefined}
                          onClick={() => void handleCommit()}
                        >
                          {commitBusy ? '提交中…' : '确认提交'}
                        </button>
                        <button
                          type="button"
                          className="ao-multi-button ao-multi-button-secondary"
                          data-testid="multi-repo-commit-cancel"
                          disabled={commitBusy}
                          onClick={closeCommitPanel}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {commitOutcome ? (
                    <div
                      className="ao-multi-result"
                      data-testid="multi-repo-commit-result"
                      role="status"
                    >
                      <div className="ao-multi-result-head">
                        <h4>{commitOutcome.partial ? '部分提交结果' : '提交结果'}</h4>
                        {commitOutcome.partial ? (
                          <span className="ao-multi-badge is-warning">部分提交</span>
                        ) : null}
                      </div>
                      {commitOutcome.partial ? (
                        <p className="ao-multi-inline-error">
                          部分成员已提交，已成功的提交不会回滚；请处理失败项后重试。
                        </p>
                      ) : null}
                      {commitOutcome.results.length ? (
                        <ul className="ao-multi-result-list">
                          {commitOutcome.results.map((result, index) => (
                            <li key={`${result.name}-${index}`} data-member-name={result.name}>
                              <strong>{result.name}</strong>
                              <span>
                                {result.committed
                                  ? `已提交 ${result.sha ? result.sha.slice(0, 7) : ''}`.trim()
                                  : result.error
                                    ? `失败：${result.error}`
                                    : `已跳过：${skippedReasonLabel(result.skipped)}`}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="ao-multi-hint">没有返回成员提交结果。</p>
                      )}
                    </div>
                  ) : null}

                  {releasePanelOpen && !selectedReleased ? (
                    <div className="ao-multi-confirm" data-testid="multi-repo-release-panel">
                      <h4>确认释放 Task Folder</h4>
                      <p>
                        将移除各 Git 成员的 worktree
                        与符号链接；保留分支与提交；有未提交改动会被拒绝；有未合并提交默认拒绝。
                      </p>
                      <label className="ao-multi-check">
                        <input
                          type="checkbox"
                          data-testid="multi-repo-release-force"
                          checked={releaseForce}
                          disabled={releaseBusy}
                          onChange={(event) => setReleaseForce(event.target.checked)}
                        />
                        <span>我有领先基线的提交，仍要释放（保留分支）</span>
                      </label>
                      <div className="ao-multi-actions">
                        <button
                          type="button"
                          className="ao-multi-button ao-multi-button-danger"
                          data-testid="multi-repo-release-confirm"
                          disabled={releaseBusy}
                          aria-busy={releaseBusy || undefined}
                          onClick={() => void handleRelease()}
                        >
                          {releaseBusy ? '释放中…' : '确认释放'}
                        </button>
                        <button
                          type="button"
                          className="ao-multi-button ao-multi-button-secondary"
                          data-testid="multi-repo-release-cancel"
                          disabled={releaseBusy}
                          onClick={closeReleasePanel}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {releaseSuccess ? (
                    <div
                      className="ao-multi-notice"
                      data-testid="multi-repo-release-success"
                      role="status"
                    >
                      <strong>已释放 Task Folder，分支已保留</strong>
                      {releaseSuccess.residual ? (
                        <p>根目录仍有文件保留，请人工检查后再清理。</p>
                      ) : null}
                    </div>
                  ) : null}

                  {inspectError ? (
                    <div
                      className="ao-multi-alert"
                      data-testid="multi-repo-inspect-error"
                      role="alert"
                    >
                      <p>{inspectError}</p>
                      <button
                        type="button"
                        className="ao-multi-button ao-multi-button-secondary ao-multi-button-small"
                        data-testid="multi-repo-inspect-retry"
                        disabled={inspectLoading}
                        onClick={() => void handleRefreshInspect()}
                      >
                        重试
                      </button>
                    </div>
                  ) : null}

                  {inspectLoading && !inspect ? (
                    <div
                      className="ao-multi-state"
                      data-testid="multi-repo-inspect-loading"
                      role="status"
                      aria-busy="true"
                    >
                      正在检查 Task Folder…
                    </div>
                  ) : null}

                  {inspect ? (
                    <div className="ao-multi-inspect-members">
                      {inspect.members.map((member) => {
                        const view = formatInspectMember(member);
                        const statusTone =
                          view.status === 'missing'
                            ? 'is-danger'
                            : view.status === 'worktree'
                              ? 'is-success'
                              : 'is-muted';
                        return (
                          <article
                            key={view.name || view.path}
                            className="ao-multi-inspect-member"
                            data-testid="multi-repo-inspect-member"
                            data-member-name={view.name}
                          >
                            <div className="ao-multi-inspect-member-head">
                              <strong className="ao-multi-inspect-member-name">{view.name}</strong>
                              <span className="ao-multi-badge">{view.kindLabel}</span>
                              <span
                                className={`ao-multi-badge ${statusTone}`}
                                title={view.statusLabel}
                              >
                                {view.status}
                              </span>
                              <span
                                className={`ao-multi-badge ${
                                  view.dirty ? 'is-warning' : 'is-success'
                                }`}
                              >
                                {view.dirtyLabel}
                              </span>
                              {view.ahead > 0 ? (
                                <span className="ao-multi-badge is-warning is-strong">
                                  {view.aheadLabel}
                                </span>
                              ) : null}
                              {view.head ? (
                                <code className="ao-multi-head" title={`HEAD ${view.head}`}>
                                  {view.head}
                                </code>
                              ) : null}
                            </div>
                            {view.dirtyFiles.length ? (
                              <p
                                className="ao-multi-dirty-files"
                                title={view.dirtyFiles.join('\n')}
                              >
                                未提交文件：{view.dirtyFiles.join('、')}
                              </p>
                            ) : null}
                            {view.diffStat ? (
                              <pre className="ao-multi-diff">{view.diffStat}</pre>
                            ) : null}
                          </article>
                        );
                      })}
                    </div>
                  ) : null}
                </>
              )}
            </section>
          </div>
        </div>
      </div>
    </Modal>
  );
}
