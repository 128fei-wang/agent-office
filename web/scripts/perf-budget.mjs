import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(SCRIPT_DIR, '..');
const JS_EXTENSIONS = new Set(['.js', '.mjs', '.cjs']);
const CSS_EXTENSIONS = new Set(['.css']);
const DEFAULT_BUDGET_KB = {
  initialJs: 160,
  initialCss: 45,
  lazyChunk: 120
};

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

function parsePositiveKb(value, label) {
  const parsed = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${label} 必须是大于 0 的数字（单位 KB）`);
  }
  return Math.round(parsed * 1024);
}

function optionalEnvKb(env, name, fallbackBytes) {
  const raw = env[name];
  if (raw === undefined || String(raw).trim() === '') return fallbackBytes;
  return parsePositiveKb(raw, name);
}

function usage() {
  return [
    '用法：node web/scripts/perf-budget.mjs [选项]',
    '',
    '读取 web/dist/assets 下的 JS/CSS 构建产物，输出原始体积、gzip 体积、初始入口与懒加载 chunk。',
    '',
    '选项：',
    '  --json                  输出机器可读 JSON',
    '  --root <目录>           指定 web 根目录（默认：脚本上级目录）',
    '  --dist <目录>           指定 dist 目录（默认：<web 根目录>/dist）',
    '  --initial-js-kb <数值>  初始 JS gzip 预算，默认 160 KB',
    '  --initial-css-kb <数值> 初始 CSS gzip 预算，默认 45 KB',
    '  --lazy-chunk-kb <数值>  单个懒加载 chunk gzip 预算，默认 120 KB',
    '  --strict                出现预算 warning 时返回退出码 1',
    '  --help, -h              显示帮助',
    '',
    '环境变量：PERF_INITIAL_JS_KB、PERF_INITIAL_CSS_KB、PERF_LAZY_CHUNK_KB（命令行优先）。',
    '退出码：0 通过/跳过/仅 warning；1 --strict 且存在 warning；2 参数或运行错误。'
  ].join('\n');
}

function parseArgs(argv, env) {
  const options = {
    json: false,
    strict: false,
    root: WEB_ROOT,
    dist: '',
    help: false,
    budgets: {
      initialJsGzipBytes: optionalEnvKb(
        env,
        'PERF_INITIAL_JS_KB',
        DEFAULT_BUDGET_KB.initialJs * 1024
      ),
      initialCssGzipBytes: optionalEnvKb(
        env,
        'PERF_INITIAL_CSS_KB',
        DEFAULT_BUDGET_KB.initialCss * 1024
      ),
      lazyChunkGzipBytes: optionalEnvKb(
        env,
        'PERF_LAZY_CHUNK_KB',
        DEFAULT_BUDGET_KB.lazyChunk * 1024
      )
    }
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const nextValue = () => {
      const value = argv[index + 1];
      if (!value) throw new Error(`${argument} 需要提供数值或目录`);
      index += 1;
      return value;
    };
    if (argument === '--json') options.json = true;
    else if (argument === '--strict') options.strict = true;
    else if (argument === '--help' || argument === '-h') options.help = true;
    else if (argument === '--root') options.root = path.resolve(nextValue());
    else if (argument.startsWith('--root=')) {
      options.root = path.resolve(argument.slice('--root='.length));
    } else if (argument === '--dist') options.dist = path.resolve(nextValue());
    else if (argument.startsWith('--dist=')) {
      options.dist = path.resolve(argument.slice('--dist='.length));
    } else if (argument === '--initial-js-kb') {
      options.budgets.initialJsGzipBytes = parsePositiveKb(nextValue(), '--initial-js-kb');
    } else if (argument.startsWith('--initial-js-kb=')) {
      options.budgets.initialJsGzipBytes = parsePositiveKb(
        argument.slice('--initial-js-kb='.length),
        '--initial-js-kb'
      );
    } else if (argument === '--initial-css-kb') {
      options.budgets.initialCssGzipBytes = parsePositiveKb(nextValue(), '--initial-css-kb');
    } else if (argument.startsWith('--initial-css-kb=')) {
      options.budgets.initialCssGzipBytes = parsePositiveKb(
        argument.slice('--initial-css-kb='.length),
        '--initial-css-kb'
      );
    } else if (argument === '--lazy-chunk-kb') {
      options.budgets.lazyChunkGzipBytes = parsePositiveKb(nextValue(), '--lazy-chunk-kb');
    } else if (argument.startsWith('--lazy-chunk-kb=')) {
      options.budgets.lazyChunkGzipBytes = parsePositiveKb(
        argument.slice('--lazy-chunk-kb='.length),
        '--lazy-chunk-kb'
      );
    } else {
      throw new Error(`未知参数：${argument}`);
    }
  }
  return options;
}

function walkAssetFiles(directory, output = []) {
  if (!fs.existsSync(directory)) return output;
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      walkAssetFiles(absolutePath, output);
      continue;
    }
    if (!entry.isFile()) continue;
    const extension = path.extname(entry.name).toLowerCase();
    if (JS_EXTENSIONS.has(extension) || CSS_EXTENSIONS.has(extension)) {
      output.push(absolutePath);
    }
  }
  return output;
}

function parseHtmlAttributes(tag) {
  const attributes = new Map();
  const pattern = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match = pattern.exec(tag);
  while (match) {
    attributes.set(match[1].toLowerCase(), match[2] ?? match[3] ?? '');
    match = pattern.exec(tag);
  }
  return attributes;
}

function resolveHtmlReference(distDirectory, reference) {
  const withoutQuery = reference.split(/[?#]/)[0].trim();
  if (!withoutQuery) return '';
  let decoded = withoutQuery;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    // Keep the raw reference when it is not valid URI encoding.
  }
  return path.resolve(distDirectory, decoded.replace(/^\/+/, ''));
}

function findInitialAssets(distDirectory) {
  const initial = new Set();
  const indexPath = path.join(distDirectory, 'index.html');
  if (!fs.existsSync(indexPath)) return { initial, foundIndex: false };
  const html = fs.readFileSync(indexPath, 'utf8');

  const scriptPattern = /<script\b[^>]*>/gi;
  let match = scriptPattern.exec(html);
  while (match) {
    const attributes = parseHtmlAttributes(match[0]);
    const source = attributes.get('src');
    if (source) {
      const resolved = resolveHtmlReference(distDirectory, source);
      if (resolved && JS_EXTENSIONS.has(path.extname(resolved).toLowerCase())) {
        initial.add(resolved);
      }
    }
    match = scriptPattern.exec(html);
  }

  const linkPattern = /<link\b[^>]*>/gi;
  match = linkPattern.exec(html);
  while (match) {
    const attributes = parseHtmlAttributes(match[0]);
    const relTokens = new Set(
      (attributes.get('rel') || '').toLowerCase().split(/\s+/).filter(Boolean)
    );
    const href = attributes.get('href');
    if (!href) {
      match = linkPattern.exec(html);
      continue;
    }
    const resolved = resolveHtmlReference(distDirectory, href);
    const extension = path.extname(resolved).toLowerCase();
    const isStyle =
      relTokens.has('stylesheet') || (relTokens.has('preload') && attributes.get('as') === 'style');
    const isScript =
      relTokens.has('modulepreload') ||
      (relTokens.has('preload') && attributes.get('as') === 'script');
    if (isStyle && CSS_EXTENSIONS.has(extension)) initial.add(resolved);
    if (isScript && JS_EXTENSIONS.has(extension)) initial.add(resolved);
    match = linkPattern.exec(html);
  }
  return { initial, foundIndex: true };
}

function buildSkippedReport(distDirectory, budgets, message) {
  return {
    status: 'skipped',
    generatedAt: new Date().toISOString(),
    distDirectory,
    assetsDirectory: path.join(distDirectory, 'assets'),
    budgets,
    summary: {
      jsFiles: 0,
      cssFiles: 0,
      initialJsRawBytes: 0,
      initialJsGzipBytes: 0,
      initialCssRawBytes: 0,
      initialCssGzipBytes: 0,
      lazyChunks: 0,
      largestLazyChunkGzipBytes: 0
    },
    initialEntries: [],
    lazyChunks: [],
    warnings: [],
    message
  };
}

function analyzeDist(options) {
  const distDirectory = options.dist || path.join(options.root, 'dist');
  const assetsDirectory = path.join(distDirectory, 'assets');
  const buildHint = `请先运行 \`pnpm --dir web build\` 后再执行本脚本（预期目录：${assetsDirectory}）。`;
  if (!fs.existsSync(assetsDirectory) || !fs.statSync(assetsDirectory).isDirectory()) {
    return buildSkippedReport(
      distDirectory,
      options.budgets,
      `未找到 web/dist/assets，已跳过性能预算判定。${buildHint}`
    );
  }

  const assetPaths = walkAssetFiles(assetsDirectory);
  if (!assetPaths.length) {
    return buildSkippedReport(
      distDirectory,
      options.budgets,
      `web/dist/assets 中没有 JS/CSS 文件，已跳过性能预算判定。${buildHint}`
    );
  }

  const { initial: htmlInitial, foundIndex } = findInitialAssets(distDirectory);
  const assetPathSet = new Set(assetPaths.map((file) => path.resolve(file)));
  const initialSet = new Set(
    Array.from(htmlInitial).filter((file) => assetPathSet.has(path.resolve(file)))
  );

  const warnings = [];
  if (!foundIndex) {
    warnings.push({
      rule: 'missing-index-html',
      message:
        '未找到 dist/index.html，无法从入口 HTML 精确识别初始资源；已退回按 index-* 文件名识别'
    });
  }
  if (!initialSet.size) {
    for (const assetPath of assetPaths) {
      if (/^index(?:[-.])[^/]+$/i.test(path.basename(assetPath))) {
        initialSet.add(path.resolve(assetPath));
      }
    }
  }
  if (!initialSet.size) {
    warnings.push({
      rule: 'missing-initial-assets',
      message: '未识别到初始入口 JS/CSS，全部构建资源暂按懒加载 chunk 统计'
    });
  }

  const entries = assetPaths.map((assetPath) => {
    const buffer = fs.readFileSync(assetPath);
    const extension = path.extname(assetPath).toLowerCase();
    const type = CSS_EXTENSIONS.has(extension) ? 'css' : 'js';
    const gzipBytes = gzipSync(buffer, { level: 9 }).length;
    const initial = initialSet.has(path.resolve(assetPath));
    return {
      path: path.relative(distDirectory, assetPath).split(path.sep).join('/'),
      type,
      initial,
      rawBytes: buffer.length,
      gzipBytes,
      budget: initial ? (type === 'js' ? 'initial-js' : 'initial-css') : 'lazy-chunk'
    };
  });
  entries.sort(
    (left, right) => right.gzipBytes - left.gzipBytes || left.path.localeCompare(right.path)
  );

  const initialEntries = entries.filter((entry) => entry.initial);
  const lazyChunks = entries.filter((entry) => !entry.initial);
  const initialJs = initialEntries.filter((entry) => entry.type === 'js');
  const initialCss = initialEntries.filter((entry) => entry.type === 'css');
  const initialJsRawBytes = initialJs.reduce((sum, entry) => sum + entry.rawBytes, 0);
  const initialJsGzipBytes = initialJs.reduce((sum, entry) => sum + entry.gzipBytes, 0);
  const initialCssRawBytes = initialCss.reduce((sum, entry) => sum + entry.rawBytes, 0);
  const initialCssGzipBytes = initialCss.reduce((sum, entry) => sum + entry.gzipBytes, 0);
  const largestLazyChunkGzipBytes = lazyChunks.reduce(
    (largest, entry) => Math.max(largest, entry.gzipBytes),
    0
  );

  if (initialJsGzipBytes > options.budgets.initialJsGzipBytes) {
    warnings.push({
      rule: 'initial-js-budget',
      message: `初始 JS gzip ${formatKb(initialJsGzipBytes)} 超出预算 ${formatKb(options.budgets.initialJsGzipBytes)}`,
      actualBytes: initialJsGzipBytes,
      budgetBytes: options.budgets.initialJsGzipBytes
    });
  }
  if (initialCssGzipBytes > options.budgets.initialCssGzipBytes) {
    warnings.push({
      rule: 'initial-css-budget',
      message: `初始 CSS gzip ${formatKb(initialCssGzipBytes)} 超出预算 ${formatKb(options.budgets.initialCssGzipBytes)}`,
      actualBytes: initialCssGzipBytes,
      budgetBytes: options.budgets.initialCssGzipBytes
    });
  }
  for (const entry of lazyChunks) {
    if (entry.gzipBytes > options.budgets.lazyChunkGzipBytes) {
      warnings.push({
        rule: 'lazy-chunk-budget',
        message: `懒加载 chunk ${entry.path} gzip ${formatKb(entry.gzipBytes)} 超出单块预算 ${formatKb(options.budgets.lazyChunkGzipBytes)}`,
        file: entry.path,
        actualBytes: entry.gzipBytes,
        budgetBytes: options.budgets.lazyChunkGzipBytes
      });
    }
  }

  return {
    status: warnings.length ? 'warning' : 'ok',
    generatedAt: new Date().toISOString(),
    distDirectory,
    assetsDirectory,
    budgets: options.budgets,
    summary: {
      jsFiles: entries.filter((entry) => entry.type === 'js').length,
      cssFiles: entries.filter((entry) => entry.type === 'css').length,
      initialJsRawBytes,
      initialJsGzipBytes,
      initialCssRawBytes,
      initialCssGzipBytes,
      lazyChunks: lazyChunks.length,
      largestLazyChunkGzipBytes
    },
    initialEntries,
    lazyChunks,
    warnings
  };
}

function printTextReport(report, options) {
  const output = globalThis.console;
  output.log('Agent Office 前端性能预算基线（KB 按 1 KB = 1024 B；gzip 为 zlib level 9）');
  output.log(`dist 目录：${report.distDirectory}`);
  output.log(
    `预算：初始 JS ≤ ${formatKb(report.budgets.initialJsGzipBytes)}，初始 CSS ≤ ${formatKb(report.budgets.initialCssGzipBytes)}，单懒加载 chunk ≤ ${formatKb(report.budgets.lazyChunkGzipBytes)}`
  );
  output.log('');

  if (report.status === 'skipped') {
    output.log(report.message);
    output.log('结果：已跳过（未判定通过）。');
    return;
  }

  const statusLabel = report.status === 'ok' ? '通过' : '警告';
  output.log(`初始入口（${statusLabel}）：`);
  if (!report.initialEntries.length) {
    output.log('  未识别到入口文件。');
  } else {
    for (const entry of report.initialEntries) {
      output.log(
        `  [${entry.initial ? '入口' : '懒加载'}] ${entry.path} · raw ${formatKb(entry.rawBytes)} · gzip ${formatKb(entry.gzipBytes)}`
      );
    }
  }
  output.log(
    `  初始 JS 合计：raw ${formatKb(report.summary.initialJsRawBytes)} · gzip ${formatKb(report.summary.initialJsGzipBytes)} / 预算 ${formatKb(report.budgets.initialJsGzipBytes)}`
  );
  output.log(
    `  初始 CSS 合计：raw ${formatKb(report.summary.initialCssRawBytes)} · gzip ${formatKb(report.summary.initialCssGzipBytes)} / 预算 ${formatKb(report.budgets.initialCssGzipBytes)}`
  );
  output.log('');
  output.log(`懒加载 chunk（${report.lazyChunks.length} 个，按 gzip 降序）：`);
  if (!report.lazyChunks.length) {
    output.log('  无。');
  } else {
    for (const chunk of report.lazyChunks) {
      const withinBudget = chunk.gzipBytes <= report.budgets.lazyChunkGzipBytes;
      output.log(
        `  [${withinBudget ? '通过' : '超预算'}] ${chunk.path} · raw ${formatKb(chunk.rawBytes)} · gzip ${formatKb(chunk.gzipBytes)}`
      );
    }
  }
  output.log('');
  output.log(
    `汇总：JS ${report.summary.jsFiles} 个，CSS ${report.summary.cssFiles} 个，懒加载 ${report.summary.lazyChunks} 个，最大懒加载 gzip ${formatKb(report.summary.largestLazyChunkGzipBytes)}`
  );
  if (report.warnings.length) {
    output.log(`预算警告 ${report.warnings.length} 项：`);
    for (const warning of report.warnings) {
      output.log(`  [警告] ${warning.rule} - ${warning.message}`);
    }
  } else {
    output.log('预算检查：全部通过。');
  }
  output.log(
    `退出策略：${options.strict ? '--strict 已启用，warning 也会失败' : '默认预算 warning 不失败，仅提示'}`
  );
}

const runtime = globalThis.process;
try {
  const options = parseArgs(runtime.argv.slice(2), runtime.env);
  if (options.help) {
    globalThis.console.log(usage());
    runtime.exitCode = 0;
  } else {
    const report = analyzeDist(options);
    if (options.json) globalThis.console.log(JSON.stringify(report, null, 2));
    else printTextReport(report, options);
    runtime.exitCode = options.strict && report.status === 'warning' ? 1 : 0;
  }
} catch (error) {
  globalThis.console.error(
    `性能预算脚本失败：${error instanceof Error ? error.message : String(error)}`
  );
  runtime.exitCode = 2;
}
