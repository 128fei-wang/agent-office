import type { StatusBarProps } from '../contracts';

export function StatusBar(props: StatusBarProps) {
  return (
    <footer className="ao-statusbar" data-testid="workspace-statusbar">
      <span>{props.run ? props.run.id : '未选择运行'}</span>
      {props.error ? <span role="alert">{props.error}</span> : null}
    </footer>
  );
}
