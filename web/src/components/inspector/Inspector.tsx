import type { InspectorProps } from '../contracts';

export function Inspector(props: InspectorProps) {
  return (
    <aside className="ao-inspector" data-testid="inspector">
      <strong>资源管理器</strong>
      <span>{props.transcript ? '已连接' : '未选择运行'}</span>
    </aside>
  );
}
