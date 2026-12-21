import type {
  AgentSessionDiff,
  AgentSessionDiffFile,
  AgentSessionDiffResponse,
  AgentSessionFileEntry,
  AgentSessionFileResponse,
  AgentSessionFilesResponse
} from '../../api/types';

export const MAX_FILE_CONTENT_BYTES = 512 * 1024;

export type SessionFileTreeMap = Record<string, AgentSessionFileEntry[] | undefined>;

export interface FlattenedSessionFileEntry {
  entry: AgentSessionFileEntry;
  depth: number;
  expanded: boolean;
  hasLoadedChildren?: boolean;
}

const FILE_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  file_changed: '文件已被外部修改，请重新加载后再保存',
  protected_file: '该文件可能包含密钥或敏感配置，不能在此查看或保存',
  too_large: '文件过大（超过 512 KB），请在外部编辑器中处理',
  binary_file: '暂不支持在二进制/非 UTF-8 文件中编辑',
  not_found: '文件不存在或已被删除',
  missing_parent: '上级目录不存在',
  bad_path: '不允许访问工作区之外的路径',
  workspace_required: '当前会话未关联工作区',
  session_archived: '会话已归档，取消归档后才能保存',
  is_directory: '目标是一个目录'
};

const LANGUAGE_LABELS: Readonly<Record<string, string>> = {
  ts: 'TypeScript',
  tsx: 'TypeScript',
  typescript: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  javascript: 'JavaScript',
  py: 'Python',
  python: 'Python',
  md: 'Markdown',
  markdown: 'Markdown',
  json: 'JSON',
  jsonc: 'JSON',
  json5: 'JSON',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  html: 'HTML',
  htm: 'HTML',
  xml: 'XML',
  yml: 'YAML',
  yaml: 'YAML',
  toml: 'TOML',
  ini: 'INI',
  sh: 'Shell',
  bash: 'Shell',
  zsh: 'Shell',
  shell: 'Shell',
  sql: 'SQL',
  go: 'Go',
  rs: 'Rust',
  rust: 'Rust',
  java: 'Java',
  c: 'C',
  h: 'C',
  cc: 'C++',
  cpp: 'C++',
  cxx: 'C++',
  hpp: 'C++',
  rb: 'Ruby',
  ruby: 'Ruby',
  php: 'PHP',
  swift: 'Swift',
  kt: 'Kotlin',
  kotlin: 'Kotlin',
  vue: 'Vue',
  svelte: 'Svelte',
  txt: '文本',
  text: '文本',
  conf: '文本'
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizePathText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const text = value.trim().replace(/\\/g, '/');
  if (!text || text.includes('\0')) return '';
  const parts = text.split('/').filter((part) => part && part !== '.');
  if (parts.some((part) => part === '..')) return '';
  return parts.join('/');
}

function normalizeEntryPath(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim().replace(/\\/g, '/');
  if (!raw || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return '';
  return normalizePathText(raw);
}

function normalizeEntryName(value: unknown): string {
  const name = normalizeText(value);
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) return '';
  return name;
}

function toNonNegativeInteger(value: unknown): number | undefined {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < 0) return undefined;
  return Math.trunc(numeric);
}

function toPositiveInteger(value: unknown): number | undefined {
  const numeric = toNonNegativeInteger(value);
  if (numeric === undefined || numeric <= 0) return undefined;
  return numeric;
}

function utf8ByteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value).length;
  let bytes = 0;
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (codePoint <= 0x7f) bytes += 1;
    else if (codePoint <= 0x7ff) bytes += 2;
    else if (codePoint <= 0xffff) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

function normalizeEntry(value: unknown): AgentSessionFileEntry | null {
  if (!isRecord(value)) return null;
  const path = normalizeEntryPath(value.path);
  const name = normalizeEntryName(value.name);
  if (!path || !name || (value.kind !== 'dir' && value.kind !== 'file')) return null;
  const size = toNonNegativeInteger(value.size);
  return {
    path,
    name,
    kind: value.kind,
    ...(value.kind === 'file' && size !== undefined ? { size } : {})
  };
}

function normalizeDiffFile(value: unknown): AgentSessionDiffFile | null {
  if (!isRecord(value)) return null;
  const path = normalizeEntryPath(value.path);
  if (!path) return null;

  const file: AgentSessionDiffFile = { path };
  const status = normalizeText(value.status);
  if (status) file.status = status;
  if (typeof value.patch === 'string') file.patch = value.patch;
  if (typeof value.patchTruncated === 'boolean') file.patchTruncated = value.patchTruncated;

  const additions = toNonNegativeInteger(value.additions);
  if (additions !== undefined) file.additions = additions;
  else if (value.additions === null) file.additions = null;

  const deletions = toNonNegativeInteger(value.deletions);
  if (deletions !== undefined) file.deletions = deletions;
  else if (value.deletions === null) file.deletions = null;

  return file;
}

export function normalizeFilesResponse(raw: unknown): AgentSessionFilesResponse | null {
  if (!isRecord(raw)) return null;
  const entries = Array.isArray(raw.entries)
    ? raw.entries
        .map((entry) => normalizeEntry(entry))
        .filter((entry): entry is AgentSessionFileEntry => entry !== null)
    : [];
  const limit = toPositiveInteger(raw.limit);

  return {
    ...(typeof raw.ok === 'boolean' ? { ok: raw.ok } : {}),
    sessionId: normalizeText(raw.sessionId),
    path: normalizePathText(raw.path),
    entries,
    truncated: raw.truncated === true,
    ...(limit !== undefined ? { limit } : {})
  };
}

export function normalizeFileResponse(raw: unknown): AgentSessionFileResponse | null {
  if (!isRecord(raw) || !isRecord(raw.file)) return null;
  const file = raw.file;
  const path = normalizeEntryPath(file.path);
  if (!path || typeof file.content !== 'string') return null;

  const hash = normalizeText(file.hash);
  if (!hash) return null;

  const size = toNonNegativeInteger(file.size) ?? utf8ByteLength(file.content);
  const language = normalizeText(file.language);
  return {
    ...(typeof raw.ok === 'boolean' ? { ok: raw.ok } : {}),
    ...(normalizeText(raw.sessionId) ? { sessionId: normalizeText(raw.sessionId) } : {}),
    file: {
      path,
      content: file.content,
      size,
      hash,
      ...(language ? { language } : {})
    }
  };
}

export function normalizeDiffResponse(raw: unknown): AgentSessionDiffResponse | null {
  if (!isRecord(raw)) return null;
  const diffRaw = isRecord(raw.diff) ? raw.diff : Array.isArray(raw.files) ? raw : null;
  if (!diffRaw) return null;

  const files = Array.isArray(diffRaw.files)
    ? diffRaw.files
        .map((file) => normalizeDiffFile(file))
        .filter((file): file is AgentSessionDiffFile => file !== null)
    : [];
  const diff: AgentSessionDiff = {
    summary: normalizeText(diffRaw.summary),
    stat: normalizeText(diffRaw.stat),
    patch: typeof diffRaw.patch === 'string' ? diffRaw.patch : '',
    truncated: diffRaw.truncated === true,
    files
  };

  return {
    ...(typeof raw.ok === 'boolean' ? { ok: raw.ok } : {}),
    diff
  };
}

export function joinEntryPath(parentPath: string, name: string): string {
  const parentText = typeof parentPath === 'string' ? parentPath.trim() : '';
  const nameText = typeof name === 'string' ? name.trim() : '';
  if (!parentText) return normalizePathText(nameText);
  if (!nameText) return normalizePathText(parentText);
  const parent = normalizePathText(parentText);
  const child = normalizePathText(nameText);
  if (!parent || !child) return '';
  return `${parent}/${child}`;
}

export function parentPathOf(path: string): string {
  const normalized = normalizePathText(path);
  const index = normalized.lastIndexOf('/');
  return index > 0 ? normalized.slice(0, index) : '';
}

export function sortEntries(entries: readonly AgentSessionFileEntry[]): AgentSessionFileEntry[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => {
      const leftDirectory = left.entry.kind === 'dir';
      const rightDirectory = right.entry.kind === 'dir';
      if (leftDirectory !== rightDirectory) return leftDirectory ? -1 : 1;

      const leftName = left.entry.name.toLowerCase();
      const rightName = right.entry.name.toLowerCase();
      if (leftName !== rightName) return leftName < rightName ? -1 : 1;

      const leftPath = left.entry.path.toLowerCase();
      const rightPath = right.entry.path.toLowerCase();
      if (leftPath !== rightPath) return leftPath < rightPath ? -1 : 1;
      return left.index - right.index;
    })
    .map((row) => row.entry);
}

export function mergeTreeChildren(
  treeMap: Readonly<SessionFileTreeMap>,
  parentPath: string,
  entries: readonly AgentSessionFileEntry[]
): SessionFileTreeMap {
  const parent = normalizePathText(parentPath);
  const normalizedEntries = entries
    .map((entry) => normalizeEntry(entry))
    .filter((entry): entry is AgentSessionFileEntry => entry !== null);
  return {
    ...treeMap,
    [parent]: sortEntries(normalizedEntries)
  };
}

interface IndexedEntry {
  entry: AgentSessionFileEntry;
  ancestors: string[];
}

function indexLoadedTree(treeMap: Readonly<SessionFileTreeMap>): IndexedEntry[] {
  const rows: IndexedEntry[] = [];
  const visited = new Set<string>();

  function visit(parentPath: string, ancestors: string[]): void {
    const entries = sortEntries(
      (treeMap[parentPath] || [])
        .map((entry) => normalizeEntry(entry))
        .filter((entry): entry is AgentSessionFileEntry => entry !== null)
    );
    for (const entry of entries) {
      if (visited.has(entry.path)) continue;
      visited.add(entry.path);
      rows.push({ entry, ancestors });
      if (entry.kind === 'dir') visit(entry.path, [...ancestors, entry.path]);
    }
  }

  visit('', []);
  return rows;
}

function matchesSearch(entry: AgentSessionFileEntry, query: string): boolean {
  return entry.name.toLowerCase().includes(query) || entry.path.toLowerCase().includes(query);
}

export function filterVisibleTree(
  treeMap: Readonly<SessionFileTreeMap>,
  query: string
): SessionFileTreeMap {
  const normalizedQuery = normalizeText(query).toLowerCase();
  const entriesByParent = Object.entries(treeMap).map(([parent, entries]) => [
    normalizePathText(parent),
    sortEntries(entries || [])
  ]) as Array<[string, AgentSessionFileEntry[]]>;

  if (!normalizedQuery) {
    return Object.fromEntries(entriesByParent);
  }

  const visiblePaths = new Set<string>();
  for (const row of indexLoadedTree(treeMap)) {
    if (!matchesSearch(row.entry, normalizedQuery)) continue;
    for (const ancestor of row.ancestors) visiblePaths.add(ancestor);
    visiblePaths.add(row.entry.path);
  }

  const filtered: SessionFileTreeMap = {};
  for (const [parent, entries] of entriesByParent) {
    const nextEntries = entries.filter((entry) => visiblePaths.has(entry.path));
    if (nextEntries.length > 0 || (parent && visiblePaths.has(parent))) {
      filtered[parent] = nextEntries;
    }
  }
  return filtered;
}

function isPathExpanded(
  expandedPaths: ReadonlySet<string> | readonly string[] | null | undefined,
  path: string
): boolean {
  if (!expandedPaths) return false;
  if (Array.isArray(expandedPaths)) return expandedPaths.includes(path);
  return (expandedPaths as ReadonlySet<string>).has(path);
}

export function flattenVisibleEntries(
  expandedPaths: ReadonlySet<string> | readonly string[],
  treeMap: Readonly<SessionFileTreeMap>,
  filterQuery = ''
): FlattenedSessionFileEntry[] {
  const query = normalizeText(filterQuery).toLowerCase();
  const activeTree = query ? filterVisibleTree(treeMap, query) : treeMap;
  const rows: FlattenedSessionFileEntry[] = [];
  const visited = new Set<string>();

  function visit(parentPath: string, depth: number): void {
    const entries = sortEntries(activeTree[parentPath] || []);
    for (const entry of entries) {
      if (visited.has(entry.path)) continue;
      visited.add(entry.path);

      if (entry.kind === 'dir') {
        const hasLoadedChildren = Object.prototype.hasOwnProperty.call(treeMap, entry.path);
        const filteredChildren = activeTree[entry.path] || [];
        const expanded = query
          ? filteredChildren.length > 0
          : isPathExpanded(expandedPaths, entry.path);
        rows.push({
          entry,
          depth,
          expanded,
          hasLoadedChildren
        });
        if (expanded) visit(entry.path, depth + 1);
      } else {
        rows.push({ entry, depth, expanded: false });
      }
    }
  }

  visit('', 0);
  return rows;
}

export function languageLabel(languageOrPath: string): string {
  const raw = normalizeText(languageOrPath).toLowerCase();
  if (!raw) return '文本';
  if (LANGUAGE_LABELS[raw]) return LANGUAGE_LABELS[raw];

  const basename = raw.split('/').pop() || raw;
  const dotIndex = basename.lastIndexOf('.');
  if (dotIndex > 0) {
    const extension = basename.slice(dotIndex + 1);
    if (LANGUAGE_LABELS[extension]) return LANGUAGE_LABELS[extension];
  }
  return '文本';
}

export function formatFileSize(bytes: number): string {
  const numeric = typeof bytes === 'number' ? bytes : Number(bytes);
  if (!Number.isFinite(numeric) || numeric <= 0) return '0 B';
  if (numeric < 1024) return `${Math.round(numeric)} B`;

  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = numeric / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rounded = value >= 100 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, '');
  return `${rounded} ${units[unitIndex]}`;
}

export function isFileDirty(currentContent: string, originalContent: string): boolean {
  return currentContent !== originalContent;
}

export function validateNewContent(content: string): string {
  if (typeof content !== 'string') return '文件内容必须是文本';
  if (content.includes('\0')) return '不能保存包含空字符的二进制内容';
  if (utf8ByteLength(content) > MAX_FILE_CONTENT_BYTES) {
    return '文件过大（超过 512 KB），请在外部编辑器中处理';
  }
  return '';
}

function normalizeErrorCode(value: unknown): string {
  const text = normalizeText(value);
  return /^[a-z][a-z0-9_]*$/i.test(text) ? text : '';
}

function extractCodeFromText(value: unknown): string {
  const text = normalizeText(value);
  if (!text) return '';
  const prefixed = text.match(/^([a-z][a-z0-9_]*)\s*(?:\(\d{3}\)|[:：])/i);
  if (prefixed) return prefixed[1];
  const direct = normalizeErrorCode(text);
  if (direct && (direct.includes('_') || Boolean(FILE_ERROR_MESSAGES[direct]))) {
    return direct;
  }
  return '';
}

function readStatus(value: unknown): number | null {
  const raw = isRecord(value) ? value.status : undefined;
  const numeric =
    typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
  return Number.isFinite(numeric) ? numeric : null;
}

export function extractFileErrorCode(error: unknown): string {
  if (typeof error === 'string') return extractCodeFromText(error);
  if (!isRecord(error)) return '';

  const directCode = normalizeErrorCode(error.code);
  if (directCode) return directCode;

  const nestedError = isRecord(error.error) ? error.error : null;
  if (nestedError) {
    const nestedCode = normalizeErrorCode(nestedError.code);
    if (nestedCode) return nestedCode;
  }

  const payload = isRecord(error.payload) ? error.payload : null;
  if (payload) {
    const payloadCode = normalizeErrorCode(payload.code) || normalizeErrorCode(payload.error);
    if (payloadCode) return payloadCode;
  }

  const errorFieldCode =
    normalizeErrorCode(error.error) || (nestedError ? normalizeErrorCode(nestedError.code) : '');
  if (errorFieldCode) return errorFieldCode;

  const messageCode =
    extractCodeFromText(error.message) ||
    (nestedError ? extractCodeFromText(nestedError.message) : '') ||
    (payload ? extractCodeFromText(payload.message) : '');
  if (messageCode) return messageCode;

  if (readStatus(error) === 409 || (payload && readStatus(payload) === 409)) {
    return 'file_changed';
  }
  return '';
}

function extractErrorDetail(error: unknown): string {
  if (typeof error === 'string') return normalizeText(error);
  if (error instanceof Error) return normalizeText(error.message);
  if (!isRecord(error)) return '';

  const payload = isRecord(error.payload) ? error.payload : null;
  return (
    normalizeText(error.message) ||
    normalizeText(error.detail) ||
    (typeof error.error === 'string' ? normalizeText(error.error) : '') ||
    (payload
      ? normalizeText(payload.message) ||
        (typeof payload.error === 'string' ? normalizeText(payload.error) : '')
      : '')
  );
}

export function formatFileError(error: unknown, fallback = '操作失败，请重试'): string {
  const code = extractFileErrorCode(error);
  if (code && FILE_ERROR_MESSAGES[code]) return FILE_ERROR_MESSAGES[code];

  const detail = extractErrorDetail(error);
  if (detail && /[\u3400-\u9fff]/.test(detail)) return detail;
  if (detail && !fallback) return detail;
  return normalizeText(fallback) || detail || '操作失败，请重试';
}

function escapeGitQuotedPath(path: string): string {
  return path
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\t/g, '\\t')
    .replace(/\n/g, '\\n');
}

function headerMatchesPath(header: string, targetPath: string): boolean {
  const path = normalizePathText(targetPath);
  if (!path) return false;
  const quoted = escapeGitQuotedPath(path);
  const escapedSpaces = path.replace(/ /g, '\\ ');

  return (
    header === `diff --git a/${path} b/${path}` ||
    header === `diff --git "a/${quoted}" "b/${quoted}"` ||
    header.endsWith(` b/${path}`) ||
    header.endsWith(` "b/${quoted}"`) ||
    header.endsWith(` b/${escapedSpaces}`)
  );
}

function extractPatchSection(patch: string, targetPath: string): string {
  if (!patch) return '';
  const headers: Array<{ start: number; header: string }> = [];
  const matcher = /^diff --git .*$/gm;
  let match: RegExpExecArray | null = matcher.exec(patch);
  while (match) {
    headers.push({ start: match.index, header: match[0].replace(/\r$/, '') });
    match = matcher.exec(patch);
  }

  for (let index = 0; index < headers.length; index += 1) {
    const current = headers[index];
    if (!headerMatchesPath(current.header, targetPath)) continue;
    const end = headers[index + 1]?.start ?? patch.length;
    return patch.slice(current.start, end).replace(/(?:\r?\n)+$/, '');
  }
  return '';
}

export function extractFilePatch(diff: AgentSessionDiff | null | undefined, path: string): string {
  const targetPath = normalizePathText(path);
  if (!targetPath || !diff) return '';

  const files = Array.isArray(diff.files) ? diff.files : [];
  const file = files.find(
    (candidate) => Boolean(candidate) && normalizePathText(candidate.path) === targetPath
  );
  if (file && typeof file.patch === 'string' && file.patch.trim()) {
    return file.patch;
  }

  const fullPatch = typeof diff.patch === 'string' ? diff.patch : '';
  return extractPatchSection(fullPatch, targetPath);
}

export function diffFileStatusLabel(status: string | null | undefined): string {
  const raw = normalizeText(status);
  switch (raw) {
    case 'M':
      return '修改';
    case 'A':
      return '新增';
    case 'D':
      return '删除';
    case '??':
      return '未跟踪';
    case 'R':
      return '重命名';
    default:
      return raw;
  }
}

export function countPatchLines(patch: string): { additions: number; deletions: number } {
  if (typeof patch !== 'string' || !patch) return { additions: 0, deletions: 0 };
  let additions = 0;
  let deletions = 0;

  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith('+') && !/^\+\+\+(?:\s|$)/.test(line)) {
      additions += 1;
    } else if (line.startsWith('-') && !/^---(?:\s|$)/.test(line)) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}
