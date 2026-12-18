import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(SCRIPT_DIR, '..');
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx']);
const CSS_EXTENSIONS = new Set(['.css']);
const COPY_ATTRIBUTE_NAMES = ['aria-label', 'title', 'placeholder', 'alt'];
const COPY_KEYWORDS = new Set([
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'default',
  'delete',
  'do',
  'else',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'new',
  'null',
  'of',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'with',
  'yield'
]);

function isTestFile(relativeFile) {
  const normalized = relativeFile.split(path.sep).join('/');
  const base = path.basename(normalized);
  return /(?:^|\/)__tests__\//.test(normalized) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(base);
}

function walkFiles(directory, extensions, output = []) {
  if (!fs.existsSync(directory)) return output;
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') {
        continue;
      }
      walkFiles(absolutePath, extensions, output);
      continue;
    }
    if (entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase())) {
      output.push(absolutePath);
    }
  }
  return output;
}

function createLineIndex(source) {
  const starts = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return (offset) => {
    const target = Math.max(0, Math.min(offset, source.length));
    let low = 0;
    let high = starts.length - 1;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (starts[middle] <= target) low = middle + 1;
      else high = middle - 1;
    }
    const lineIndex = Math.max(0, high);
    return {
      line: lineIndex + 1,
      column: target - starts[lineIndex] + 1
    };
  };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findMatchingBrace(source, openIndex, limit = source.length) {
  let depth = 0;
  let quote = '';
  for (let index = openIndex; index < limit; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (quote) {
      if (character === '\\') {
        index += 1;
        continue;
      }
      if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === "'" || character === '`') {
      quote = character;
      continue;
    }
    if (character === '/' && next === '*') {
      const close = source.indexOf('*/', index + 2);
      if (close === -1 || close >= limit) return -1;
      index = close + 1;
      continue;
    }
    if (character === '/' && next === '/') {
      const newline = source.indexOf('\n', index + 2);
      index = newline === -1 || newline >= limit ? limit : newline;
      continue;
    }
    if (character === '{') depth += 1;
    if (character === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function findTagEnd(source, from, limit = source.length) {
  let braceDepth = 0;
  let quote = '';
  for (let index = from; index < limit; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (quote) {
      if (character === '\\') {
        index += 1;
        continue;
      }
      if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === "'" || character === '`') {
      quote = character;
      continue;
    }
    if (character === '/' && next === '*') {
      const close = source.indexOf('*/', index + 2);
      if (close === -1 || close >= limit) return -1;
      index = close + 1;
      continue;
    }
    if (character === '/' && next === '/') {
      const newline = source.indexOf('\n', index + 2);
      index = newline === -1 || newline >= limit ? limit : newline;
      continue;
    }
    if (character === '{') braceDepth += 1;
    if (character === '}' && braceDepth > 0) braceDepth -= 1;
    if (character === '>' && braceDepth === 0) return index;
  }
  return -1;
}

function parseAttributeValue(attrs, from) {
  let index = from;
  while (index < attrs.length && /\s/.test(attrs[index])) index += 1;
  const character = attrs[index];
  if (character === '"' || character === "'") {
    let value = '';
    let cursor = index + 1;
    while (cursor < attrs.length) {
      if (attrs[cursor] === '\\') {
        value += attrs[cursor + 1] || '';
        cursor += 2;
        continue;
      }
      if (attrs[cursor] === character) break;
      value += attrs[cursor];
      cursor += 1;
    }
    return { dynamic: false, value, start: index };
  }
  if (character === '{') {
    const close = findMatchingBrace(attrs, index);
    if (close === -1) return { dynamic: true, value: '', start: index };
    return {
      dynamic: true,
      value: attrs.slice(index + 1, close).trim(),
      start: index
    };
  }
  let cursor = index;
  while (cursor < attrs.length && !/[\s>]/.test(attrs[cursor])) cursor += 1;
  return { dynamic: false, value: attrs.slice(index, cursor), start: index };
}

function parseJsxAttributes(attrs) {
  const result = new Map();
  let hasSpread = false;
  let index = 0;
  while (index < attrs.length) {
    while (index < attrs.length && /\s/.test(attrs[index])) index += 1;
    if (index >= attrs.length) break;
    if (attrs.startsWith('{...', index)) {
      hasSpread = true;
      const close = findMatchingBrace(attrs, index);
      index = close === -1 ? attrs.length : close + 1;
      continue;
    }
    if (!/[A-Za-z_$:]/.test(attrs[index])) {
      index += 1;
      continue;
    }
    const nameStart = index;
    while (index < attrs.length && /[\w$:.-]/.test(attrs[index])) index += 1;
    const name = attrs.slice(nameStart, index);
    while (index < attrs.length && /\s/.test(attrs[index])) index += 1;
    if (attrs[index] !== '=') {
      result.set(name, { present: true, hasEquals: false, dynamic: false, value: '' });
      continue;
    }
    index += 1;
    const parsed = parseAttributeValue(attrs, index);
    result.set(name, {
      present: true,
      hasEquals: true,
      dynamic: parsed.dynamic,
      value: parsed.value
    });
    if (parsed.dynamic) {
      const open = attrs.indexOf('{', index);
      const close = open === -1 ? -1 : findMatchingBrace(attrs, open);
      index = close === -1 ? attrs.length : close + 1;
    } else {
      while (index < attrs.length && /\s/.test(attrs[index])) index += 1;
      if (attrs[index] === '"' || attrs[index] === "'") {
        const quote = attrs[index];
        index += 1;
        while (index < attrs.length && attrs[index] !== quote) {
          if (attrs[index] === '\\') index += 1;
          index += 1;
        }
        index += 1;
      } else {
        while (index < attrs.length && !/[\s>]/.test(attrs[index])) index += 1;
      }
    }
  }
  return { attributes: result, hasSpread };
}

function findOpeningTags(source, tagName) {
  const tags = [];
  const pattern = new RegExp(`<${escapeRegExp(tagName)}(?=[\\s/>])`, 'g');
  let match = pattern.exec(source);
  while (match) {
    const start = match.index;
    const attrsStart = start + match[0].length;
    const end = findTagEnd(source, attrsStart);
    if (end === -1) break;
    const raw = source.slice(start, end + 1);
    const attrs = source.slice(attrsStart, end);
    const parsed = parseJsxAttributes(attrs);
    tags.push({
      start,
      end,
      attrsStart,
      selfClosing: /\/\s*>$/.test(raw),
      attributes: parsed.attributes,
      hasSpread: parsed.hasSpread
    });
    pattern.lastIndex = end + 1;
    match = pattern.exec(source);
  }
  return tags;
}

function hasMeaningfulAccessibleValue(attribute) {
  if (!attribute || !attribute.present || !attribute.hasEquals) return false;
  const value = attribute.value.trim();
  if (!value) return false;
  if (!attribute.dynamic) return true;
  return !/^(?:''|""|``|null|undefined|false|0)$/.test(value);
}

function hasAccessibleNameAttribute(tag) {
  for (const name of ['aria-label', 'aria-labelledby', 'title']) {
    if (hasMeaningfulAccessibleValue(tag.attributes.get(name))) return true;
  }
  return false;
}

function hasQuotedVisibleText(expression) {
  let index = 0;
  while (index < expression.length) {
    const quote = expression[index];
    if (quote !== '"' && quote !== "'" && quote !== '`') {
      index += 1;
      continue;
    }
    let value = '';
    index += 1;
    while (index < expression.length) {
      if (expression[index] === '\\') {
        value += expression[index + 1] || '';
        index += 2;
        continue;
      }
      if (expression[index] === quote) break;
      value += expression[index];
      index += 1;
    }
    if (/[A-Za-z0-9\u3400-\u9fff]/.test(value)) return true;
    index += 1;
  }
  return false;
}

function expressionProvidesButtonText(expression) {
  const trimmed = expression
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .trim();
  if (!trimmed) return false;
  if (hasQuotedVisibleText(trimmed)) return true;
  if (trimmed.includes('<')) return false;
  const identifiers = trimmed.match(/[A-Za-z_$][\w$]*/g) || [];
  return identifiers.some(
    (identifier) =>
      !COPY_KEYWORDS.has(identifier) && !/(?:icon|glyph|svg|symbol)$/i.test(identifier)
  );
}

function buttonChildrenProvideText(children) {
  let plainText = '';
  const expressions = [];
  let index = 0;
  while (index < children.length) {
    if (children.startsWith('{/*', index)) {
      const close = children.indexOf('*/}', index + 3);
      index = close === -1 ? children.length : close + 3;
      continue;
    }
    if (children.startsWith('<!--', index)) {
      const close = children.indexOf('-->', index + 4);
      index = close === -1 ? children.length : close + 3;
      continue;
    }
    if (children[index] === '{') {
      const close = findMatchingBrace(children, index);
      if (close === -1) break;
      expressions.push(children.slice(index + 1, close));
      index = close + 1;
      continue;
    }
    if (children[index] === '<') {
      const end = findTagEnd(children, index + 1);
      index = end === -1 ? children.length : end + 1;
      continue;
    }
    plainText += children[index];
    index += 1;
  }
  const visiblePlainText = plainText
    .replace(/&(?:[a-z]+|#\d+|#x[0-9a-f]+);/gi, ' ')
    .replace(/\s+/g, ' ');
  if (/[A-Za-z0-9\u3400-\u9fff]/.test(visiblePlainText)) return true;
  return expressions.some(expressionProvidesButtonText);
}

function maskJsComments(source) {
  const characters = Array.from(source);
  let quote = '';
  let index = 0;
  while (index < characters.length) {
    const character = characters[index];
    const next = characters[index + 1];
    if (quote) {
      if (character === '\\') {
        index += 2;
        continue;
      }
      if (character === quote) quote = '';
      index += 1;
      continue;
    }
    if (character === '"' || character === "'" || character === '`') {
      quote = character;
      index += 1;
      continue;
    }
    if (character === '/' && next === '/') {
      characters[index] = ' ';
      characters[index + 1] = ' ';
      index += 2;
      while (index < characters.length && characters[index] !== '\n') {
        characters[index] = ' ';
        index += 1;
      }
      continue;
    }
    if (character === '/' && next === '*') {
      characters[index] = ' ';
      characters[index + 1] = ' ';
      index += 2;
      while (index < characters.length) {
        if (characters[index] === '*' && characters[index + 1] === '/') {
          characters[index] = ' ';
          characters[index + 1] = ' ';
          index += 2;
          break;
        }
        if (characters[index] !== '\n') characters[index] = ' ';
        index += 1;
      }
      continue;
    }
    index += 1;
  }
  return characters.join('');
}

function looksLikeEnglishCopy(text) {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length < 5 || normalized.length > 120) return false;
  if (/[\u3400-\u9fff]/.test(normalized)) return false;
  if (
    /[()[\]{}<>;=:|&`]|=>|==|\b(?:const|let|var|function|return|import|export|class|interface)\b/.test(
      normalized
    )
  ) {
    return false;
  }
  if (/\$|--/.test(normalized) || !/[A-Z]/.test(normalized)) return false;
  if (/^(?:https?:|\/|\.\/|#)/i.test(normalized)) return false;
  const words = normalized.match(/[A-Za-z][A-Za-z'-]*/g) || [];
  if (words.length < 2) return false;
  if (words.some((word) => COPY_KEYWORDS.has(word.toLowerCase()))) return false;
  return words.join('').length >= 6;
}

function addCopyCandidate(index, file, phrase, offset, lineAt) {
  const normalized = phrase.replace(/\s+/g, ' ').trim();
  if (!looksLikeEnglishCopy(normalized)) return;
  const location = lineAt(offset);
  const entry = index.get(normalized) || {
    phrase: normalized,
    count: 0,
    locations: []
  };
  entry.count += 1;
  if (entry.locations.length < 5) {
    entry.locations.push({ file, line: location.line, column: location.column });
  }
  index.set(normalized, entry);
}

function scanTsxFile(relativeFile, source, report, copyIndex, lineAt) {
  const buttons = findOpeningTags(source, 'button');
  for (const tag of buttons) {
    report.summary.buttonsScanned += 1;
    if (tag.selfClosing) {
      if (!hasAccessibleNameAttribute(tag)) {
        report.issues.push({
          severity: tag.hasSpread ? 'warning' : 'error',
          rule: 'button-accessible-name',
          file: relativeFile,
          ...lineAt(tag.start),
          message: tag.hasSpread
            ? '按钮含展开属性，静态检查无法确认是否提供可访问名称'
            : '自闭合按钮缺少 aria-label、aria-labelledby 或 title'
        });
      }
      continue;
    }
    if (hasAccessibleNameAttribute(tag)) continue;
    const closePattern = /<\/button\s*>/g;
    closePattern.lastIndex = tag.end + 1;
    const closeMatch = closePattern.exec(source);
    const children = closeMatch ? source.slice(tag.end + 1, closeMatch.index) : '';
    if (closeMatch && buttonChildrenProvideText(children)) continue;
    report.issues.push({
      severity: tag.hasSpread || !closeMatch ? 'warning' : 'error',
      rule: 'button-accessible-name',
      file: relativeFile,
      ...lineAt(tag.start),
      message: !closeMatch
        ? '未找到按钮闭合标签，无法静态确认可访问名称'
        : tag.hasSpread
          ? '按钮含展开属性，静态检查无法确认是否提供可访问名称'
          : '按钮缺少可见文本，且未提供 aria-label、aria-labelledby 或 title'
    });
  }

  const images = findOpeningTags(source, 'img');
  for (const tag of images) {
    report.summary.imagesScanned += 1;
    if (tag.attributes.has('alt')) continue;
    report.issues.push({
      severity: tag.hasSpread ? 'warning' : 'error',
      rule: 'image-alt',
      file: relativeFile,
      ...lineAt(tag.start),
      message: tag.hasSpread
        ? '图片含展开属性，静态检查无法确认是否提供 alt'
        : '图片缺少 alt 属性；装饰性图片应显式使用 alt=""'
    });
  }

  const idPattern = /\bid\s*=\s*(?:"([^"\n]+)"|'([^'\n]+)'|\{\s*(?:"([^"\n]+)"|'([^'\n]+)')\s*\})/g;
  let idMatch = idPattern.exec(source);
  while (idMatch) {
    const value = idMatch[1] || idMatch[2] || idMatch[3] || idMatch[4] || '';
    if (value.trim()) {
      const id = value.trim();
      const rows = report.literalIds.get(id) || [];
      rows.push({ file: relativeFile, ...lineAt(idMatch.index) });
      report.literalIds.set(id, rows);
    }
    idMatch = idPattern.exec(source);
  }

  const copySource = maskJsComments(source);
  const jsxTextPattern = />([^<>{}]+)</g;
  let textMatch = jsxTextPattern.exec(copySource);
  while (textMatch) {
    const phrase = textMatch[1];
    addCopyCandidate(copyIndex, relativeFile, phrase, textMatch.index + 1, lineAt);
    textMatch = jsxTextPattern.exec(copySource);
  }

  for (const attributeName of COPY_ATTRIBUTE_NAMES) {
    const attributePattern = new RegExp(
      `\\b${escapeRegExp(attributeName)}\\s*=\\s*(?:"([^"\\n]+)"|'([^'\\n]+)')`,
      'g'
    );
    let attributeMatch = attributePattern.exec(copySource);
    while (attributeMatch) {
      addCopyCandidate(
        copyIndex,
        relativeFile,
        attributeMatch[1] || attributeMatch[2] || '',
        attributeMatch.index,
        lineAt
      );
      attributeMatch = attributePattern.exec(copySource);
    }
  }
}

function maskCssComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
}

function collectCssRules(source, start = 0, end = source.length, output = []) {
  let cursor = start;
  while (cursor < end) {
    const open = source.indexOf('{', cursor);
    if (open === -1 || open >= end) break;
    let selectorStart = cursor;
    for (let index = open - 1; index >= cursor; index -= 1) {
      if (source[index] === ';' || source[index] === '}' || source[index] === '{') {
        selectorStart = index + 1;
        break;
      }
    }
    const selector = source.slice(selectorStart, open).trim();
    const close = findMatchingBrace(source, open, end);
    if (close === -1) break;
    const bodyStart = open + 1;
    if (selector.startsWith('@')) {
      if (/^@(?:media|supports|layer|container|document|scope)\b/.test(selector)) {
        collectCssRules(source, bodyStart, close, output);
      }
    } else if (selector) {
      output.push({
        selector,
        body: source.slice(bodyStart, close),
        open,
        bodyStart
      });
    }
    cursor = close + 1;
  }
  return output;
}

function bodyHasVisibleFocusIndicator(body) {
  const boxShadows = Array.from(body.matchAll(/box-shadow\s*:\s*([^;]+);/gi));
  if (boxShadows.some((match) => !/^none\b/i.test(match[1].trim()))) return true;
  const outline = /outline\s*:\s*([^;]+);/i.exec(body);
  if (outline && !/^(?:none|0)\b/i.test(outline[1].trim())) return true;
  const borders = Array.from(body.matchAll(/border(?:-color)?\s*:\s*([^;]+);/gi));
  return borders.some((match) => /var\(--ao-(?:accent|focus)/i.test(match[1]));
}

function selectorClasses(selector) {
  return new Set(selector.match(/\.[A-Za-z_][\w-]*/g) || []);
}

function colorDeclarationMatches(body) {
  const pattern =
    /(?:#[0-9a-fA-F]{8}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3,4})\b|(?:rgba?|hsla?)\([^)]*\)/g;
  const matches = [];
  let match = pattern.exec(body);
  while (match) {
    const before = body.slice(Math.max(0, match.index - 24), match.index);
    const likelyUrlFragment =
      /url\(\s*['"]?$/i.test(before) || before.lastIndexOf('url(') > before.lastIndexOf(')');
    if (!likelyUrlFragment) matches.push({ value: match[0], offset: match.index });
    match = pattern.exec(body);
  }
  return matches;
}

function scanCssFile(relativeFile, source, report, lineAt) {
  const masked = maskCssComments(source);
  const rules = collectCssRules(masked);
  report.summary.cssRulesScanned += rules.length;
  const isTokens = path.basename(relativeFile).toLowerCase() === 'tokens.css';
  const visibleFocusClasses = new Set();
  for (const rule of rules) {
    if (
      /:focus(?:-visible|-within)?\b/.test(rule.selector) &&
      bodyHasVisibleFocusIndicator(rule.body)
    ) {
      for (const className of selectorClasses(rule.selector)) visibleFocusClasses.add(className);
    }
  }

  for (const rule of rules) {
    if (!isTokens) {
      for (const color of colorDeclarationMatches(rule.body)) {
        report.issues.push({
          severity: 'error',
          rule: 'hardcoded-color',
          file: relativeFile,
          ...lineAt(rule.bodyStart + color.offset),
          message: `CSS 硬编码颜色 ${color.value}，请改用 tokens.css 变量`
        });
      }
    }

    const outlineMatch = /outline\s*:\s*(?:none|0)(?:\s*!important)?\s*;/i.exec(rule.body);
    if (!outlineMatch) continue;
    if (bodyHasVisibleFocusIndicator(rule.body)) continue;
    const classes = selectorClasses(rule.selector);
    const pairedByClass = Array.from(classes).some((className) =>
      visibleFocusClasses.has(className)
    );
    const explicitNonKeyboardFocus =
      /:focus:not\(\s*:focus-visible\s*\)/.test(rule.selector) && pairedByClass;
    if (pairedByClass || explicitNonKeyboardFocus) continue;
    report.issues.push({
      severity: 'warning',
      rule: 'outline-without-focus',
      file: relativeFile,
      ...lineAt(rule.bodyStart + outlineMatch.index),
      message:
        '移除 outline 后未在同文件发现可匹配的可见焦点样式，请确认有焦点环或父级 :focus-within 替代'
    });
  }
}

function parseCssColor(raw) {
  const value = raw.trim().toLowerCase();
  const hexMatch = /^#([0-9a-f]{3,8})$/.exec(value);
  if (hexMatch) {
    const rawHex = hexMatch[1];
    if (rawHex.length === 3 || rawHex.length === 4) {
      return {
        r: parseInt(rawHex[0] + rawHex[0], 16),
        g: parseInt(rawHex[1] + rawHex[1], 16),
        b: parseInt(rawHex[2] + rawHex[2], 16),
        a: rawHex.length === 4 ? parseInt(rawHex[3] + rawHex[3], 16) / 255 : 1
      };
    }
    if (rawHex.length === 6 || rawHex.length === 8) {
      return {
        r: parseInt(rawHex.slice(0, 2), 16),
        g: parseInt(rawHex.slice(2, 4), 16),
        b: parseInt(rawHex.slice(4, 6), 16),
        a: rawHex.length === 8 ? parseInt(rawHex.slice(6, 8), 16) / 255 : 1
      };
    }
    return null;
  }
  const rgbMatch = /^rgba?\(\s*([^)]+)\)$/.exec(value);
  if (!rgbMatch) return null;
  const parts = rgbMatch[1]
    .split(/[\s,/]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 3) return null;
  const channel = (part) =>
    part.endsWith('%') ? (Number.parseFloat(part) / 100) * 255 : Number.parseFloat(part);
  const alpha = parts.length >= 4 ? Number.parseFloat(parts[3]) : 1;
  const r = channel(parts[0]);
  const g = channel(parts[1]);
  const b = channel(parts[2]);
  if (![r, g, b, alpha].every(Number.isFinite)) return null;
  return {
    r: Math.max(0, Math.min(255, r)),
    g: Math.max(0, Math.min(255, g)),
    b: Math.max(0, Math.min(255, b)),
    a: Math.max(0, Math.min(1, alpha))
  };
}

function compositeColor(foreground, background) {
  return {
    r: foreground.r * foreground.a + background.r * (1 - foreground.a),
    g: foreground.g * foreground.a + background.g * (1 - foreground.a),
    b: foreground.b * foreground.a + background.b * (1 - foreground.a),
    a: 1
  };
}

function relativeLuminance(color) {
  const linear = [color.r, color.g, color.b].map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}

function contrastRatio(foreground, background) {
  const solidForeground = compositeColor(foreground, background);
  const left = relativeLuminance(solidForeground);
  const right = relativeLuminance(background);
  const lighter = Math.max(left, right);
  const darker = Math.min(left, right);
  return (lighter + 0.05) / (darker + 0.05);
}

function parseCustomProperties(block) {
  const properties = new Map();
  const pattern = /(--ao-[\w-]+)\s*:\s*([^;]+);/g;
  let match = pattern.exec(block);
  while (match) {
    properties.set(match[1], match[2].trim());
    match = pattern.exec(block);
  }
  return properties;
}

function extractThemeTokens(source) {
  const masked = maskCssComments(source);
  const lightMatch = /:root\s*\{/.exec(masked);
  const darkMatch = /:root\[data-theme=['"]dark['"]\]\s*\{/.exec(masked);
  const blockFor = (match) => {
    if (!match) return new Map();
    const open = masked.indexOf('{', match.index);
    const close = findMatchingBrace(masked, open);
    return close === -1 ? new Map() : parseCustomProperties(masked.slice(open + 1, close));
  };
  return {
    light: blockFor(lightMatch),
    dark: blockFor(darkMatch)
  };
}

function computeContrastBaseline(tokensPath) {
  if (!fs.existsSync(tokensPath)) return [];
  const source = fs.readFileSync(tokensPath, 'utf8');
  const themes = extractThemeTokens(source);
  const pairs = [
    ['正文 / 页面背景', '--ao-text', '--ao-bg'],
    ['正文 / 卡片表面', '--ao-text', '--ao-surface'],
    ['次级正文 / 卡片表面', '--ao-text-2', '--ao-surface'],
    ['弱提示文字 / 卡片表面', '--ao-muted', '--ao-surface'],
    ['最弱文字 / 卡片表面', '--ao-faint', '--ao-surface'],
    ['强调文字 / 卡片表面', '--ao-accent', '--ao-surface'],
    ['成功文字 / 卡片表面', '--ao-success', '--ao-surface'],
    ['警告文字 / 卡片表面', '--ao-warning', '--ao-surface'],
    ['危险文字 / 卡片表面', '--ao-danger', '--ao-surface']
  ];
  const rows = [];
  for (const [themeName, properties] of [
    ['浅色', themes.light],
    ['深色', themes.dark]
  ]) {
    for (const [label, foregroundToken, backgroundToken] of pairs) {
      const foreground = parseCssColor(properties.get(foregroundToken) || '');
      const background = parseCssColor(properties.get(backgroundToken) || '');
      if (!foreground || !background) continue;
      const ratio = contrastRatio(foreground, background);
      rows.push({
        theme: themeName,
        label,
        foregroundToken,
        backgroundToken,
        ratio: Number(ratio.toFixed(2)),
        minimum: 4.5,
        passes: ratio >= 4.5
      });
    }
  }
  return rows;
}

function usage() {
  return [
    '用法：node web/scripts/a11y-audit.mjs [选项]',
    '',
    '选项：',
    '  --json          输出机器可读 JSON',
    '  --strict        警告或对比度未达标时也返回退出码 1',
    '  --root <目录>   指定 web 根目录（默认：脚本上级目录）',
    '  --help, -h      显示帮助',
    '',
    '退出码：0 无错误（或仅警告且未启用 --strict）；1 存在错误/strict 警告；2 参数或运行错误。'
  ].join('\n');
}

function parseArgs(argv) {
  const options = {
    json: false,
    strict: false,
    root: WEB_ROOT,
    help: false
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--json') options.json = true;
    else if (argument === '--strict') options.strict = true;
    else if (argument === '--help' || argument === '-h') options.help = true;
    else if (argument === '--root') {
      const value = argv[index + 1];
      if (!value) throw new Error('--root 需要提供目录');
      options.root = path.resolve(value);
      index += 1;
    } else if (argument.startsWith('--root=')) {
      options.root = path.resolve(argument.slice('--root='.length));
    } else {
      throw new Error(`未知参数：${argument}`);
    }
  }
  return options;
}

function run(options) {
  const srcDirectory = path.join(options.root, 'src');
  if (!fs.existsSync(srcDirectory)) {
    throw new Error(`未找到源码目录：${srcDirectory}`);
  }
  const tsxFiles = walkFiles(srcDirectory, SOURCE_EXTENSIONS).filter(
    (file) => !isTestFile(path.relative(srcDirectory, file))
  );
  const cssFiles = walkFiles(srcDirectory, CSS_EXTENSIONS).filter(
    (file) => !isTestFile(path.relative(srcDirectory, file))
  );
  const report = {
    root: options.root,
    generatedAt: new Date().toISOString(),
    summary: {
      tsxFilesScanned: tsxFiles.length,
      cssFilesScanned: cssFiles.length,
      buttonsScanned: 0,
      imagesScanned: 0,
      cssRulesScanned: 0,
      errors: 0,
      warnings: 0,
      contrastFailures: 0,
      copyCandidates: 0
    },
    issues: [],
    contrast: [],
    copyCandidates: [],
    literalIds: new Map()
  };
  const copyIndex = new Map();

  for (const absolutePath of tsxFiles) {
    const source = fs.readFileSync(absolutePath, 'utf8');
    const relativeFile = path.relative(options.root, absolutePath).split(path.sep).join('/');
    scanTsxFile(relativeFile, source, report, copyIndex, createLineIndex(source));
  }
  for (const absolutePath of cssFiles) {
    const source = fs.readFileSync(absolutePath, 'utf8');
    const relativeFile = path.relative(options.root, absolutePath).split(path.sep).join('/');
    scanCssFile(relativeFile, source, report, createLineIndex(source));
  }

  for (const [id, rows] of report.literalIds.entries()) {
    const byFile = new Map();
    for (const row of rows) {
      const existing = byFile.get(row.file) || [];
      existing.push(row);
      byFile.set(row.file, existing);
    }
    const duplicatedInFile = Array.from(byFile.values()).some((items) => items.length > 1);
    if (rows.length > 1) {
      report.issues.push({
        severity: duplicatedInFile ? 'error' : 'warning',
        rule: 'duplicate-id',
        file: rows[0].file,
        line: rows[0].line,
        column: rows[0].column,
        message: `字面量 id="${id}" 出现 ${rows.length} 次，涉及 ${byFile.size} 个文件；请确认不会同时挂载`
      });
    }
  }
  delete report.literalIds;

  const tokensPath = path.join(options.root, 'src', 'styles', 'tokens.css');
  report.contrast = computeContrastBaseline(tokensPath);
  report.summary.contrastFailures = report.contrast.filter((row) => !row.passes).length;
  report.summary.errors = report.issues.filter((issue) => issue.severity === 'error').length;
  report.summary.warnings =
    report.issues.filter((issue) => issue.severity === 'warning').length +
    report.summary.contrastFailures;

  report.copyCandidates = Array.from(copyIndex.values())
    .sort((left, right) => right.count - left.count || left.phrase.localeCompare(right.phrase))
    .slice(0, 15);
  report.summary.copyCandidates = report.copyCandidates.length;
  report.issues.sort(
    (left, right) =>
      (left.severity === right.severity ? 0 : left.severity === 'error' ? -1 : 1) ||
      left.file.localeCompare(right.file) ||
      left.line - right.line ||
      left.rule.localeCompare(right.rule)
  );

  return report;
}

function printTextReport(report, options) {
  const output = globalThis.console;
  output.log('Agent Office 可访问性与质量审计');
  output.log(`根目录：${report.root}`);
  output.log(
    `扫描：${report.summary.tsxFilesScanned} 个 TS/TSX 文件，${report.summary.cssFilesScanned} 个 CSS 文件（测试文件已排除）`
  );
  output.log(
    `覆盖：${report.summary.buttonsScanned} 个按钮，${report.summary.imagesScanned} 张图片，${report.summary.cssRulesScanned} 条 CSS 规则`
  );
  output.log('');

  if (!report.issues.length) {
    output.log('未发现静态错误或警告。');
  } else {
    output.log(`发现 ${report.issues.length} 项：`);
    for (const issue of report.issues) {
      const label = issue.severity === 'error' ? '错误' : '警告';
      output.log(
        `[${label}] ${issue.rule} ${issue.file}:${issue.line}:${issue.column} - ${issue.message}`
      );
    }
  }

  output.log('');
  output.log('对比度基线（tokens.css，WCAG AA 正文阈值 4.5:1；仅提示，不阻断）：');
  if (!report.contrast.length) {
    output.log('  未解析到可计算的颜色 token。');
  } else {
    for (const row of report.contrast) {
      output.log(
        `  ${row.passes ? '通过' : '警告'} ${row.theme} · ${row.label}：${row.ratio.toFixed(2)}:1（${row.foregroundToken} / ${row.backgroundToken}）`
      );
    }
  }

  output.log('');
  output.log('英文用户可见文案候选（启发式，Top 15，不计失败）：');
  if (!report.copyCandidates.length) {
    output.log('  未发现候选。');
  } else {
    report.copyCandidates.forEach((candidate, index) => {
      const location = candidate.locations[0];
      const where = location ? `，首见 ${location.file}:${location.line}` : '';
      output.log(`  ${index + 1}. "${candidate.phrase}" ×${candidate.count}${where}`);
    });
  }

  output.log('');
  output.log(
    `汇总：错误 ${report.summary.errors}，警告 ${report.summary.warnings}（其中对比度 ${report.summary.contrastFailures}），文案候选 ${report.summary.copyCandidates}`
  );
  output.log(
    `退出策略：${options.strict ? '--strict 已启用，警告也会失败' : '默认仅错误失败；警告与对比度候选不阻断'}`
  );
}

const runtime = globalThis.process;
try {
  const options = parseArgs(runtime.argv.slice(2));
  if (options.help) {
    globalThis.console.log(usage());
    runtime.exitCode = 0;
  } else {
    const report = run(options);
    if (options.json) globalThis.console.log(JSON.stringify(report, null, 2));
    else printTextReport(report, options);
    const shouldFail = report.summary.errors > 0 || (options.strict && report.summary.warnings > 0);
    runtime.exitCode = shouldFail ? 1 : 0;
  }
} catch (error) {
  globalThis.console.error(
    `审计脚本失败：${error instanceof Error ? error.message : String(error)}`
  );
  runtime.exitCode = 2;
}
