import { useState } from 'react';
import type { ComposerProps } from '../contracts';

export function Composer(props: ComposerProps) {
  const [text, setText] = useState('');
  async function submit() {
    if (!text.trim() || props.sending) return;
    try {
      await props.onSend({ text, target: 'coordinator', mode: 'immediate' });
      setText('');
    } catch {
      // error is shown through props.error
    }
  }
  return (
    <div className="ao-composer" data-testid="composer">
      <textarea value={text} onChange={(event) => setText(event.target.value)} rows={2} />
      <button type="button" disabled={props.sending} onClick={() => void submit()}>
        {props.sending ? '发送中…' : '发送'}
      </button>
      {props.error ? <span role="alert">{props.error}</span> : null}
      {props.notice ? <span>{props.notice}</span> : null}
    </div>
  );
}
