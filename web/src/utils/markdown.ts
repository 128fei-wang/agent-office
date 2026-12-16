export type MarkdownInline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: MarkdownInline[] }
  | { type: 'em'; children: MarkdownInline[] }
  | { type: 'link'; href: string; children: MarkdownInline[] }
  | { type: 'image'; src: string; alt: string; title?: string }
  | { type: 'br' };

export type MarkdownTableAlign = 'left' | 'center' | 'right';

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; inlines: MarkdownInline[] }
  | { type: 'paragraph'; inlines: MarkdownInline[] }
  | { type: 'code'; language: string; code: string }
  | { type: 'list'; ordered: boolean; items: MarkdownInline[][] }
  | { type: 'blockquote'; blocks: MarkdownBlock[] }
  | {
      type: 'table';
      align: MarkdownTableAlign[];
      header: MarkdownInline[][];
      rows: MarkdownInline[][][];
    }
  | { type: 'hr' };

const MAX_MARKDOWN_INPUT = 200_000;
const MAX_INLINE_DEPTH = 12;
const FENCE_PATTERN = /^ {0,3}(`{3,})(.*)$/;
const FENCE_CLOSE_PATTERN = /^ {0,3}(`{3,})[ \t]*$/;
const HEADING_PATTERN = /^ {0,3}(#{1,4})[ \t]+(.+)$/;
const HORIZONTAL_RULE_PATTERN = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/;
const UNORDERED_LIST_PATTERN = /^ {0,3}[-*+][ \t]+(.*)$/;
const ORDERED_LIST_PATTERN = /^ {0,3}\d+\.[ \t]+(.*)$/;
const BLOCKQUOTE_PATTERN = /^ {0,3}>[ \t]?(.*)$/;
const TABLE_DELIMITER_PATTERN = /^:?-{3,}:?$/;

interface TableRow {
  cells: string[];
  hasPipe: boolean;
}

interface TableStart {
  align: MarkdownTableAlign[];
  header: string[];
}

interface ParsedImageTarget {
  src: string;
  title?: string;
}

function isWhitespace(value: string | undefined): boolean {
  return value === ' ' || value === '\t' || value === '\r' || value === '\n';
}

function isWordCharacter(value: string | undefined): boolean {
  if (!value) return false;
  const code = value.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const value = raw.trim();
  if (!value || /\s/.test(value) || hasControlCharacter(value)) return false;
  const lower = value.toLowerCase();
  if (lower.startsWith('https://')) return value.length > 'https://'.length;
  if (lower.startsWith('http://')) return value.length > 'http://'.length;
  return false;
}

export function isSafeMarkdownImageSrc(raw: unknown): raw is string {
  return isSafeHttpUrl(raw);
}

export function isSafeMarkdownHref(raw: unknown): raw is string {
  if (isSafeHttpUrl(raw)) return true;
  if (typeof raw !== 'string') return false;
  const value = raw.trim();
  if (!value || /\s/.test(value) || hasControlCharacter(value)) return false;
  const lower = value.toLowerCase();
  if (lower.startsWith('mailto:')) return value.length > 'mailto:'.length;
  return false;
}

function appendText(inlines: MarkdownInline[], text: string): void {
  if (!text) return;
  const last = inlines[inlines.length - 1];
  if (last?.type === 'text') {
    last.text += text;
    return;
  }
  inlines.push({ type: 'text', text });
}

function normalizeCodeSpan(value: string): string {
  if (
    value.length >= 2 &&
    value.startsWith(' ') &&
    value.endsWith(' ') &&
    value.trim().length > 0
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function findClosingParen(input: string, openIndex: number): number {
  let depth = 0;
  for (let index = openIndex; index < input.length; index += 1) {
    const char = input[index];
    if (char === '(') {
      depth += 1;
    } else if (char === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function parseImageTarget(raw: string): ParsedImageTarget | null {
  const value = raw.trim();
  if (!value) return null;
  let src = value;
  let title: string | undefined;
  const last = value[value.length - 1];
  if (last === '"' || last === "'") {
    const titleOpen = value.lastIndexOf(last, value.length - 2);
    if (titleOpen > 0 && (value[titleOpen - 1] === ' ' || value[titleOpen - 1] === '\t')) {
      src = value.slice(0, titleOpen).trim();
      title = value.slice(titleOpen + 1, value.length - 1);
    }
  }
  if (!isSafeMarkdownImageSrc(src)) return null;
  return title === undefined ? { src } : { src, title };
}

function findStrongClose(input: string, start: number): number {
  let close = input.indexOf('**', start);
  while (close !== -1) {
    if (close > start && !isWhitespace(input[close - 1])) return close;
    close = input.indexOf('**', close + 2);
  }
  return -1;
}

function findStarClose(input: string, start: number): number {
  let close = input.indexOf('*', start);
  while (close !== -1) {
    if (!isWhitespace(input[close - 1]) && input[close + 1] !== '*') return close;
    close = input.indexOf('*', close + 1);
  }
  return -1;
}

function findUnderscoreClose(input: string, start: number): number {
  let close = input.indexOf('_', start);
  while (close !== -1) {
    const validBoundary = !isWordCharacter(input[close + 1]) && input[close + 1] !== '_';
    if (!isWhitespace(input[close - 1]) && validBoundary) return close;
    close = input.indexOf('_', close + 1);
  }
  return -1;
}

function parseInlineRange(input: string, allowLinks: boolean, depth: number): MarkdownInline[] {
  if (depth > MAX_INLINE_DEPTH) return input ? [{ type: 'text', text: input }] : [];

  const out: MarkdownInline[] = [];
  let index = 0;

  while (index < input.length) {
    const char = input[index];

    if (char === '!' && input[index + 1] === '[') {
      const labelEnd = input.indexOf(']', index + 2);
      if (labelEnd === -1) {
        appendText(out, input.slice(index));
        break;
      }
      const parenOpen = labelEnd + 1;
      if (input[parenOpen] !== '(') {
        appendText(out, '!');
        index += 1;
        continue;
      }
      const parenClose = findClosingParen(input, parenOpen);
      if (parenClose === -1) {
        appendText(out, input.slice(index));
        break;
      }
      const target = parseImageTarget(input.slice(parenOpen + 1, parenClose));
      if (!target) {
        appendText(out, input.slice(index, parenClose + 1));
        index = parenClose + 1;
        continue;
      }
      const alt = input.slice(index + 2, labelEnd);
      out.push(
        target.title === undefined
          ? { type: 'image', src: target.src, alt }
          : { type: 'image', src: target.src, alt, title: target.title }
      );
      index = parenClose + 1;
      continue;
    }

    if (char === '`') {
      let runLength = 1;
      while (input[index + runLength] === '`') runLength += 1;
      const delimiter = input.slice(index, index + runLength);
      const close = input.indexOf(delimiter, index + runLength);
      if (close !== -1) {
        const content = normalizeCodeSpan(input.slice(index + runLength, close));
        out.push({ type: 'code', text: content });
        index = close + runLength;
      } else {
        appendText(out, delimiter);
        index += runLength;
      }
      continue;
    }

    if (char === '*' && input[index + 1] === '*') {
      const close = findStrongClose(input, index + 2);
      if (close !== -1 && close > index + 2 && !isWhitespace(input[index + 2])) {
        out.push({
          type: 'strong',
          children: parseInlineRange(input.slice(index + 2, close), allowLinks, depth + 1)
        });
        index = close + 2;
      } else {
        appendText(out, '**');
        index += 2;
      }
      continue;
    }

    if (char === '*') {
      const next = input[index + 1];
      if (next && !isWhitespace(next) && next !== '*') {
        const close = findStarClose(input, index + 1);
        if (close !== -1 && close > index + 1) {
          out.push({
            type: 'em',
            children: parseInlineRange(input.slice(index + 1, close), allowLinks, depth + 1)
          });
          index = close + 1;
          continue;
        }
      }
      appendText(out, '*');
      index += 1;
      continue;
    }

    if (char === '_') {
      const next = input[index + 1];
      const canOpen = !isWordCharacter(input[index - 1]) && Boolean(next) && !isWhitespace(next);
      if (canOpen && next !== '_') {
        const close = findUnderscoreClose(input, index + 1);
        if (close !== -1 && close > index + 1) {
          out.push({
            type: 'em',
            children: parseInlineRange(input.slice(index + 1, close), allowLinks, depth + 1)
          });
          index = close + 1;
          continue;
        }
      }
      appendText(out, '_');
      index += 1;
      continue;
    }

    if (char === '[' && allowLinks) {
      const labelEnd = input.indexOf(']', index + 1);
      if (labelEnd === -1) {
        appendText(out, input.slice(index));
        break;
      }
      const raw = input.slice(index, labelEnd + 1);
      if (input[labelEnd + 1] !== '(' || labelEnd === index + 1) {
        appendText(out, raw);
        index = labelEnd + 1;
        continue;
      }
      const parenOpen = labelEnd + 1;
      const parenClose = findClosingParen(input, parenOpen);
      if (parenClose === -1) {
        appendText(out, input.slice(index));
        break;
      }
      const target = input.slice(parenOpen + 1, parenClose).trim();
      const fullSource = input.slice(index, parenClose + 1);
      if (!isSafeMarkdownHref(target)) {
        appendText(out, fullSource);
        index = parenClose + 1;
        continue;
      }
      out.push({
        type: 'link',
        href: target,
        children: parseInlineRange(input.slice(index + 1, labelEnd), false, depth + 1)
      });
      index = parenClose + 1;
      continue;
    }

    const start = index;
    index += 1;
    while (index < input.length) {
      const candidate = input[index];
      if (
        candidate === '`' ||
        candidate === '*' ||
        candidate === '_' ||
        (candidate === '!' && input[index + 1] === '[') ||
        (candidate === '[' && allowLinks)
      ) {
        break;
      }
      index += 1;
    }
    appendText(out, input.slice(start, index));
  }

  return out;
}

export function parseMarkdownInline(input: string): MarkdownInline[] {
  if (typeof input !== 'string' || !input) return [];
  const source = input.length > MAX_MARKDOWN_INPUT ? input.slice(0, MAX_MARKDOWN_INPUT) : input;
  return parseInlineRange(source, true, 0);
}

function fenceMatch(line: string): { length: number; language: string } | null {
  const match = line.match(FENCE_PATTERN);
  if (!match) return null;
  const info = match[2].trim();
  if (info.includes('`')) return null;
  return {
    length: match[1].length,
    language: info ? info.split(/[ \t]+/)[0] : ''
  };
}

function startsBlock(line: string): boolean {
  return (
    FENCE_PATTERN.test(line) ||
    HEADING_PATTERN.test(line) ||
    HORIZONTAL_RULE_PATTERN.test(line) ||
    BLOCKQUOTE_PATTERN.test(line) ||
    UNORDERED_LIST_PATTERN.test(line) ||
    ORDERED_LIST_PATTERN.test(line)
  );
}

function hasUnescapedTrailingPipe(line: string): boolean {
  if (!line.endsWith('|')) return false;
  let backslashes = 0;
  for (let index = line.length - 2; index >= 0 && line[index] === '\\'; index -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 0;
}

function splitTableRow(line: string): TableRow {
  const trimmed = line.trim();
  let start = trimmed.startsWith('|') ? 1 : 0;
  const end =
    trimmed.length > start && hasUnescapedTrailingPipe(trimmed)
      ? trimmed.length - 1
      : trimmed.length;
  if (start > end) start = end;

  const cells: string[] = [];
  let cell = '';
  let hasPipe = trimmed.startsWith('|');
  for (let index = start; index < end; index += 1) {
    const char = trimmed[index];
    if (char === '\\' && trimmed[index + 1] === '|') {
      cell += '|';
      index += 1;
      continue;
    }
    if (char === '|') {
      cells.push(cell.trim());
      cell = '';
      hasPipe = true;
      continue;
    }
    cell += char;
  }
  cells.push(cell.trim());
  return { cells, hasPipe };
}

function parseTableDelimiter(line: string): MarkdownTableAlign[] | null {
  const row = splitTableRow(line);
  if (!row.hasPipe || row.cells.length === 0) return null;
  const align: MarkdownTableAlign[] = [];
  for (const cell of row.cells) {
    if (!TABLE_DELIMITER_PATTERN.test(cell)) return null;
    if (cell.startsWith(':') && cell.endsWith(':')) {
      align.push('center');
    } else if (cell.endsWith(':')) {
      align.push('right');
    } else {
      align.push('left');
    }
  }
  return align;
}

function detectTableStart(lines: string[], index: number): TableStart | null {
  if (index + 1 >= lines.length) return null;
  const headerRow = splitTableRow(lines[index]);
  if (!headerRow.hasPipe || headerRow.cells.every((cell) => !cell)) return null;
  const align = parseTableDelimiter(lines[index + 1]);
  if (!align || align.length !== headerRow.cells.length) return null;
  return { align, header: headerRow.cells };
}

function normalizeTableCells(cells: string[], count: number): string[] {
  const normalized = cells.slice(0, count);
  while (normalized.length < count) normalized.push('');
  return normalized;
}

function joinParagraphLines(lines: string[]): MarkdownInline[] {
  const inlines: MarkdownInline[] = [];
  lines.forEach((line, index) => {
    if (index > 0) inlines.push({ type: 'br' });
    for (const inline of parseMarkdownInline(line)) {
      if (inline.type === 'text' && inlines[inlines.length - 1]?.type === 'text') {
        appendText(inlines, inline.text);
      } else {
        inlines.push(inline);
      }
    }
  });
  return inlines;
}

export function parseMarkdown(input: string): MarkdownBlock[] {
  if (typeof input !== 'string' || !input) return [];
  const source = input.length > MAX_MARKDOWN_INPUT ? input.slice(0, MAX_MARKDOWN_INPUT) : input;
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = fenceMatch(line);
    if (fence) {
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length) {
        const close = lines[index].match(FENCE_CLOSE_PATTERN);
        if (close && close[1].length >= fence.length) {
          index += 1;
          break;
        }
        codeLines.push(lines[index]);
        index += 1;
      }
      blocks.push({
        type: 'code',
        language: fence.language,
        code: codeLines.join('\n')
      });
      continue;
    }

    const tableStart = detectTableStart(lines, index);
    if (tableStart) {
      index += 2;
      const rows: MarkdownInline[][][] = [];
      while (index < lines.length && lines[index].trim() && !startsBlock(lines[index])) {
        const row = splitTableRow(lines[index]);
        if (!row.hasPipe) break;
        rows.push(
          normalizeTableCells(row.cells, tableStart.header.length).map((cell) =>
            parseMarkdownInline(cell)
          )
        );
        index += 1;
      }
      blocks.push({
        type: 'table',
        align: tableStart.align,
        header: tableStart.header.map((cell) => parseMarkdownInline(cell)),
        rows
      });
      continue;
    }

    if (HORIZONTAL_RULE_PATTERN.test(line)) {
      blocks.push({ type: 'hr' });
      index += 1;
      continue;
    }

    const heading = line.match(HEADING_PATTERN);
    if (heading) {
      const headingText = heading[2].replace(/[ \t]+#+[ \t]*$/, '').trim();
      blocks.push({
        type: 'heading',
        level: heading[1].length as 1 | 2 | 3 | 4,
        inlines: parseMarkdownInline(headingText)
      });
      index += 1;
      continue;
    }

    if (BLOCKQUOTE_PATTERN.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length) {
        const quote = lines[index].match(BLOCKQUOTE_PATTERN);
        if (!quote) break;
        quoteLines.push(quote[1]);
        index += 1;
      }
      blocks.push({ type: 'blockquote', blocks: parseMarkdown(quoteLines.join('\n')) });
      continue;
    }

    const orderedMatch = line.match(ORDERED_LIST_PATTERN);
    const unorderedMatch = orderedMatch ? null : line.match(UNORDERED_LIST_PATTERN);
    if (orderedMatch || unorderedMatch) {
      const ordered = Boolean(orderedMatch);
      const items: MarkdownInline[][] = [];
      while (index < lines.length) {
        const item = ordered
          ? lines[index].match(ORDERED_LIST_PATTERN)
          : lines[index].match(UNORDERED_LIST_PATTERN);
        if (!item) break;
        items.push(parseMarkdownInline(item[1]));
        index += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    const paragraphLines = [line];
    index += 1;
    while (
      index < lines.length &&
      lines[index].trim() &&
      !startsBlock(lines[index]) &&
      !detectTableStart(lines, index)
    ) {
      paragraphLines.push(lines[index]);
      index += 1;
    }
    blocks.push({ type: 'paragraph', inlines: joinParagraphLines(paragraphLines) });
  }

  return blocks;
}
