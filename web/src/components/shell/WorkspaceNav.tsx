import type { ReactNode } from 'react';
import { viewShortcutHint } from './shortcuts';
import './workspaceNav.css';

export type WorkspaceView = 'main' | 'worktrees' | 'bots' | 'timeline' | 'workflows' | 'ecosystem';

export interface WorkspaceNavProps {
  activeView: WorkspaceView;
  onSelect: (view: WorkspaceView) => void;
}

interface NavItem {
  id: WorkspaceView;
  label: string;
  hint: string;
  icon: ReactNode;
}

function RunIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M3.2 4.2h9.6v7.6H3.2z" rx="1.5" />
      <path d="M5.4 8h5.2M8 5.4v5.2" strokeLinecap="round" />
    </svg>
  );
}

function WorktreeIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <circle cx="4.2" cy="3.4" r="1.6" />
      <circle cx="11.8" cy="6.4" r="1.6" />
      <circle cx="4.2" cy="12.6" r="1.6" />
      <path
        d="M4.2 5v6M5.8 3.9h2.4a2 2 0 0 1 2 2v.5M4.2 9.4h2.6a2 2 0 0 0 2-2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function BotIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <rect x="2.2" y="4.4" width="11.6" height="8.6" rx="2.2" />
      <path d="M8 2.2v2.2" strokeLinecap="round" />
      <circle cx="5.8" cy="8.4" r="0.9" />
      <circle cx="10.2" cy="8.4" r="0.9" />
      <path d="M5.6 10.8h4.8" strokeLinecap="round" />
    </svg>
  );
}

function TimelineIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M4 3v10" strokeLinecap="round" />
      <circle cx="4" cy="5" r="1.4" />
      <circle cx="11" cy="8" r="1.4" />
      <circle cx="4" cy="11" r="1.4" />
      <path d="M5.4 5h2.2A2 2 0 0 1 9.6 7M9.4 8H5.4v3" strokeLinecap="round" />
    </svg>
  );
}

function WorkflowIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <rect x="2.4" y="2.4" width="4.2" height="4.2" rx="1" />
      <rect x="9.4" y="9.4" width="4.2" height="4.2" rx="1" />
      <path d="M6.6 4.5h1.8a2 2 0 0 1 2 2v2.9" strokeLinecap="round" />
    </svg>
  );
}

function EcosystemIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <rect x="2" y="2" width="4.4" height="4.4" rx="1" />
      <rect x="9.6" y="2" width="4.4" height="4.4" rx="1" />
      <rect x="2" y="9.6" width="4.4" height="4.4" rx="1" />
      <path d="M11.8 9.6v4.4M9.6 11.8h4.4" strokeLinecap="round" />
    </svg>
  );
}

const NAV_ITEMS: NavItem[] = [
  { id: 'main', label: '主会话', hint: '和主 Agent 对话，直接完成或协调任务', icon: <RunIcon /> },
  {
    id: 'worktrees',
    label: '工作树',
    hint: 'worktree 状态、PR 与同题竞速',
    icon: <WorktreeIcon />
  },
  {
    id: 'bots',
    label: 'AI 同事',
    hint: '从模板创建 AI 同事，绑定自动化并对话',
    icon: <BotIcon />
  },
  { id: 'timeline', label: '协作时间线', hint: '多 Agent 协作回放与回执', icon: <TimelineIcon /> },
  {
    id: 'workflows',
    label: '流程与自动化',
    hint: 'Durable Workflows 与触发记录',
    icon: <WorkflowIcon />
  },
  {
    id: 'ecosystem',
    label: '生态中心',
    hint: '自动化、Skills/MCP 与 Agent 目录',
    icon: <EcosystemIcon />
  }
];

export function WorkspaceNav({ activeView, onSelect }: WorkspaceNavProps) {
  return (
    <nav className="ao-workspace-nav" aria-label="工作区主导航" data-testid="workspace-nav">
      {NAV_ITEMS.map((item) => {
        const active = activeView === item.id;
        return (
          <button
            key={item.id}
            type="button"
            className={`ao-workspace-nav-item${active ? ' is-active' : ''}`}
            aria-current={active ? 'page' : undefined}
            title={`${item.hint}（${viewShortcutHint(item.id)}）`}
            data-testid={`nav-${item.id}`}
            onClick={() => onSelect(item.id)}
          >
            <span className="ao-workspace-nav-icon">{item.icon}</span>
            <span className="ao-workspace-nav-label">{item.label}</span>
          </button>
        );
      })}
      <span className="ao-workspace-nav-note" aria-hidden="true">
        一个工作区，六个入口
      </span>
    </nav>
  );
}
