import type { MailboxModalProps } from '../contracts';

export function MailboxModal(props: MailboxModalProps) {
  if (!props.open) return null;
  return (
    <div role="dialog" aria-label="邮箱、线程与多 Run" data-testid="mailbox-modal">
      <button type="button" onClick={props.onClose}>
        关闭
      </button>
      <p>邮箱、线程与多 Run</p>
    </div>
  );
}
