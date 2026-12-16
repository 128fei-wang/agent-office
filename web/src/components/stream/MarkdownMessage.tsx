import { Fragment, memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  isSafeMarkdownHref,
  isSafeMarkdownImageSrc,
  parseMarkdown,
  type MarkdownBlock,
  type MarkdownInline
} from '../../utils/markdown';

export interface MarkdownMessageProps {
  text: string;
  className?: string;
}

type CopyState = 'idle' | 'copying' | 'copied' | 'failed';

function renderInlines(inlines: MarkdownInline[], keyPrefix: string): ReactNode[] {
  return inlines.map((inline, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (inline.type) {
      case 'text':
        return <Fragment key={key}>{inline.text}</Fragment>;
      case 'code':
        return (
          <code className="ao-markdown-inline-code" key={key}>
            {inline.text}
          </code>
        );
      case 'strong':
        return <strong key={key}>{renderInlines(inline.children, key)}</strong>;
      case 'em':
        return <em key={key}>{renderInlines(inline.children, key)}</em>;
      case 'link':
        if (!isSafeMarkdownHref(inline.href)) {
          return <Fragment key={key}>{renderInlines(inline.children, key)}</Fragment>;
        }
        return (
          <a
            key={key}
            className="ao-markdown-link"
            href={inline.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {renderInlines(inline.children, key)}
          </a>
        );
      case 'image':
        if (!isSafeMarkdownImageSrc(inline.src)) {
          return <Fragment key={key}>{inline.alt}</Fragment>;
        }
        return (
          <img
            key={key}
            className="ao-markdown-image"
            src={inline.src}
            alt={inline.alt}
            title={inline.title}
            loading="lazy"
            referrerPolicy="no-referrer"
          />
        );
      case 'br':
        return <Fragment key={key}>{'\n'}</Fragment>;
    }
  });
}

function copyLabel(state: CopyState): string {
  if (state === 'copying') return '复制中…';
  if (state === 'copied') return '已复制';
  if (state === 'failed') return '复制失败';
  return '复制';
}

function copyAriaLabel(state: CopyState): string {
  if (state === 'copying') return '正在复制代码';
  if (state === 'copied') return '代码已复制';
  if (state === 'failed') return '复制失败，重试复制代码';
  return '复制代码';
}

function MarkdownCodeBlock({
  code,
  language,
  blockKey
}: {
  code: string;
  language: string;
  blockKey: string;
}) {
  const [copyState, setCopyState] = useState<CopyState>('idle');

  useEffect(() => {
    setCopyState('idle');
  }, [code]);

  async function handleCopy() {
    if (copyState === 'copying' || copyState === 'copied') return;
    setCopyState('copying');
    try {
      const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
      if (!clipboard || typeof clipboard.writeText !== 'function') {
        throw new Error('clipboard unavailable');
      }
      await clipboard.writeText(code);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  }

  const busy = copyState === 'copying';
  const completed = copyState === 'copied';

  return (
    <div className="ao-markdown-code-block" data-testid="markdown-code-block" key={blockKey}>
      <div className="ao-markdown-code-head">
        {language ? (
          <span className="ao-markdown-code-language" data-testid="markdown-code-language">
            {language}
          </span>
        ) : (
          <span className="ao-markdown-code-spacer" aria-hidden="true" />
        )}
        <button
          type="button"
          className="ao-markdown-copy"
          data-copy-state={copyState}
          aria-label={copyAriaLabel(copyState)}
          aria-busy={busy ? true : undefined}
          disabled={busy || completed}
          onClick={() => {
            void handleCopy();
          }}
        >
          <span aria-live="polite">{copyLabel(copyState)}</span>
        </button>
      </div>
      <pre
        className="ao-markdown-code-scroll"
        tabIndex={0}
        aria-label={language ? `${language} 代码块` : '代码块'}
      >
        <code className="ao-markdown-code">{code}</code>
      </pre>
    </div>
  );
}

function renderBlock(block: MarkdownBlock, blockIndex: number): ReactNode {
  const key = `block-${blockIndex}`;
  switch (block.type) {
    case 'heading': {
      const children = renderInlines(block.inlines, key);
      const className = `ao-markdown-heading is-level-${block.level}`;
      if (block.level === 1) {
        return (
          <h1 className={className} key={key}>
            {children}
          </h1>
        );
      }
      if (block.level === 2) {
        return (
          <h2 className={className} key={key}>
            {children}
          </h2>
        );
      }
      if (block.level === 3) {
        return (
          <h3 className={className} key={key}>
            {children}
          </h3>
        );
      }
      return (
        <h4 className={className} key={key}>
          {children}
        </h4>
      );
    }
    case 'paragraph':
      return (
        <p className="ao-markdown-paragraph" key={key}>
          {renderInlines(block.inlines, key)}
        </p>
      );
    case 'code':
      return (
        <MarkdownCodeBlock blockKey={key} key={key} code={block.code} language={block.language} />
      );
    case 'list': {
      const items = block.items.map((item, itemIndex) => (
        <li key={`${key}-item-${itemIndex}`}>{renderInlines(item, `${key}-item-${itemIndex}`)}</li>
      ));
      return block.ordered ? (
        <ol className="ao-markdown-list" key={key}>
          {items}
        </ol>
      ) : (
        <ul className="ao-markdown-list" key={key}>
          {items}
        </ul>
      );
    }
    case 'blockquote':
      return (
        <blockquote className="ao-markdown-blockquote" key={key}>
          {renderBlocks(block.blocks, key)}
        </blockquote>
      );
    case 'table':
      return (
        <div
          className="ao-md-table-wrap"
          key={key}
          role="region"
          aria-label="Markdown 表格"
          tabIndex={0}
        >
          <table className="ao-md-table">
            <thead>
              <tr>
                {block.header.map((cell, columnIndex) => (
                  <th
                    key={`${key}-head-${columnIndex}`}
                    scope="col"
                    style={{ textAlign: block.align[columnIndex] || 'left' }}
                  >
                    {renderInlines(cell, `${key}-head-${columnIndex}`)}
                  </th>
                ))}
              </tr>
            </thead>
            {block.rows.length ? (
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={`${key}-row-${rowIndex}`}>
                    {row.map((cell, columnIndex) => (
                      <td
                        key={`${key}-cell-${rowIndex}-${columnIndex}`}
                        style={{ textAlign: block.align[columnIndex] || 'left' }}
                      >
                        {renderInlines(cell, `${key}-cell-${rowIndex}-${columnIndex}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            ) : null}
          </table>
        </div>
      );
    case 'hr':
      return <hr className="ao-markdown-hr" key={key} />;
  }
}

function renderBlocks(blocks: MarkdownBlock[], keyPrefix = 'md'): ReactNode[] {
  const nodes: ReactNode[] = [];
  blocks.forEach((block, index) => {
    const key = `${keyPrefix}-${index}`;
    if (index > 0) {
      nodes.push(<Fragment key={`${key}-break`}>{'\n'}</Fragment>);
    }
    nodes.push(renderBlock(block, index));
  });
  return nodes;
}

export const MarkdownMessage = memo(function MarkdownMessage({
  text,
  className
}: MarkdownMessageProps) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  const rootClass = className ? `ao-markdown ${className}` : 'ao-markdown';

  return (
    <div className={rootClass} data-testid="markdown-message">
      {renderBlocks(blocks)}
    </div>
  );
});
