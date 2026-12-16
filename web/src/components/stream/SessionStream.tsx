import type { SessionStreamProps } from '../contracts';

export function SessionStream(props: SessionStreamProps) {
  if (props.error && !props.transcript) {
    return (
      <div className="ao-stream" data-testid="session-stream">
        <p role="alert">{props.error}</p>
        <button type="button" onClick={props.onRetry}>
          重试
        </button>
      </div>
    );
  }
  return (
    <div className="ao-stream" data-testid="session-stream">
      <p>{props.loading && !props.transcript ? '正在读取会话…' : '会话流'}</p>
    </div>
  );
}
