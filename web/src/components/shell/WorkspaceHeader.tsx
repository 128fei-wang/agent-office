import type { HeaderProps } from '../contracts';

export function WorkspaceHeader(props: HeaderProps) {
  return (
    <header className="ao-header" data-testid="workspace-header">
      <button type="button" onClick={props.onToggleSidebar} aria-label="切换导航">
        ☰
      </button>
      <span>{props.run?.objective || 'Agent Office 工作区'}</span>
      <button type="button" onClick={props.onRefresh}>
        {props.loading ? '刷新中…' : '刷新'}
      </button>
      <button type="button" onClick={props.onNewRun}>
        新建运行
      </button>
    </header>
  );
}
