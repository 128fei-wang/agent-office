import type { NewRunModalProps } from '../contracts';

export function NewRunModal(props: NewRunModalProps) {
  if (!props.open) return null;
  return (
    <div className="ao-modal" role="dialog" aria-label="新建运行" data-testid="new-run-modal">
      <button type="button" onClick={props.onClose}>
        关闭
      </button>
      <p>新建运行</p>
      {props.error ? <p role="alert">{props.error}</p> : null}
    </div>
  );
}
