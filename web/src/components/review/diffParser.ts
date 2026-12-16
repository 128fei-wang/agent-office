export type DiffRowKind = 'context' | 'add' | 'delete';

export interface DiffRow {
  id: number;
  file: string;
  kind: DiffRowKind;
  oldLine: number | null;
  newLine: number | null;
  content: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  newStart: number;
  rows: DiffRow[];
}

export interface DiffFile {
  path: string;
  additions: number;
  deletions: number;
  binary: boolean;
  hunks: DiffHunk[];
  rows: DiffRow[];
}

export interface ParsedDiff {
  files: DiffFile[];
  truncated: boolean;
}

export const MAX_DIFF_PARSE_CHARS = 300_000;

function decodeQuotedPath(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const decoded: unknown = JSON.parse(trimmed);
      if (typeof decoded === 'string') return decoded;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function cleanDiffPath(raw: string): string {
  let value = decodeQuotedPath(raw);
  if (value === '/dev/null') return '';
  if (value.startsWith('a/') || value.startsWith('b/')) value = value.slice(2);
  return value;
}

function pathFromHeader(rest: string): string {
  const at = rest.indexOf(' b/');
  if (at >= 0) return cleanDiffPath(rest.slice(at + 1));
  const parts = rest.trim().split(/\s+/);
  return parts.length >= 2 ? cleanDiffPath(parts[parts.length - 1]) : cleanDiffPath(rest);
}

function createFile(path: string): DiffFile {
  return {
    path,
    additions: 0,
    deletions: 0,
    binary: false,
    hunks: [],
    rows: []
  };
}

export function parseUnifiedDiff(raw: string): ParsedDiff {
  const source = String(raw || '');
  const truncatedByLimit = source.length > MAX_DIFF_PARSE_CHARS;
  const text = source.slice(0, MAX_DIFF_PARSE_CHARS).replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const files: DiffFile[] = [];

  let currentFile: DiffFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldLine = 1;
  let newLine = 1;
  let oldRemaining = 0;
  let newRemaining = 0;
  let nextRowId = 0;

  function addFile(path: string): DiffFile {
    const file = createFile(path);
    files.push(file);
    currentHunk = null;
    oldRemaining = 0;
    newRemaining = 0;
    return file;
  }

  function appendRow(
    file: DiffFile,
    kind: DiffRowKind,
    oldNumber: number | null,
    newNumber: number | null,
    content: string
  ): void {
    const row: DiffRow = {
      id: nextRowId,
      file: file.path,
      kind,
      oldLine: oldNumber,
      newLine: newNumber,
      content
    };
    nextRowId += 1;
    file.rows.push(row);
    if (currentHunk) currentHunk.rows.push(row);
    if (kind === 'add') file.additions += 1;
    if (kind === 'delete') file.deletions += 1;
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];

    if (currentHunk && currentFile && (oldRemaining > 0 || newRemaining > 0)) {
      if (line.startsWith('\\')) continue;
      if (line.startsWith('+')) {
        appendRow(currentFile, 'add', null, newLine, line.slice(1));
        newLine += 1;
        newRemaining -= 1;
        continue;
      }
      if (line.startsWith('-')) {
        appendRow(currentFile, 'delete', oldLine, null, line.slice(1));
        oldLine += 1;
        oldRemaining -= 1;
        continue;
      }
      if (line.startsWith(' ')) {
        appendRow(currentFile, 'context', oldLine, newLine, line.slice(1));
        oldLine += 1;
        newLine += 1;
        oldRemaining -= 1;
        newRemaining -= 1;
        continue;
      }
      if (line === '' && oldRemaining > 0 && newRemaining > 0) {
        appendRow(currentFile, 'context', oldLine, newLine, '');
        oldLine += 1;
        newLine += 1;
        oldRemaining -= 1;
        newRemaining -= 1;
        continue;
      }
      currentHunk = null;
      oldRemaining = 0;
      newRemaining = 0;
    }

    if (line.startsWith('\\')) continue;

    if (line.startsWith('diff --git ')) {
      currentFile = addFile(pathFromHeader(line.slice('diff --git '.length)));
      continue;
    }

    if (line.startsWith('--- ')) {
      const path = cleanDiffPath(line.slice(4));
      if (!currentFile) currentFile = addFile(path);
      continue;
    }

    if (line.startsWith('+++ ')) {
      const path = cleanDiffPath(line.slice(4));
      if (!currentFile) {
        currentFile = addFile(path);
      } else if (path && currentFile.path !== path) {
        currentFile.path = path;
        for (const row of currentFile.rows) row.file = path;
      }
      continue;
    }

    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      if (!currentFile) currentFile = addFile('');
      const file = currentFile;
      file.binary = true;
      continue;
    }

    const hunkHeader = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (hunkHeader) {
      if (!currentFile) currentFile = addFile('');
      const file = currentFile;
      oldLine = Number(hunkHeader[1]);
      newLine = Number(hunkHeader[3]);
      oldRemaining = hunkHeader[2] === undefined ? 1 : Number(hunkHeader[2]);
      newRemaining = hunkHeader[4] === undefined ? 1 : Number(hunkHeader[4]);
      currentHunk = {
        header: line,
        oldStart: oldLine,
        newStart: newLine,
        rows: []
      };
      file.hunks.push(currentHunk);
    }
  }

  const truncated = truncatedByLimit || /^diff is too large|^\.\.\. truncated/im.test(text);
  return { files, truncated };
}
