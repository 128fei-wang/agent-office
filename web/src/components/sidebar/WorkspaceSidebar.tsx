import type { SidebarProps } from '../contracts';

export function WorkspaceSidebar(props: SidebarProps) {
  return (
    <aside className="ao-sidebar" data-testid="workspace-sidebar">
      <div>
        <strong>Agent Office</strong>
        <button type="button" onClick={props.onNewRun}>
          新建运行
        </button>
      </div>
      <div>{props.runs.length ? `${props.runs.length} 个运行` : '还没有运行'}</div>
    </aside>
  );
}
