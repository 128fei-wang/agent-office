import type { RemoteHostsModalProps } from '../contracts';

export function RemoteHostsModal(props: RemoteHostsModalProps) {
  if (!props.open) return null;
  return (
    <div role="dialog" aria-label="主机、配对与放置" data-testid="remote-hosts-modal">
      <button type="button" onClick={props.onClose}>
        关闭
      </button>
      <p>主机、配对与放置</p>
    </div>
  );
}
