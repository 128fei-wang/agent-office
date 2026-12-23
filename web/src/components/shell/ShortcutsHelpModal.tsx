import { Fragment } from 'react';
import { Modal } from '../modal/Modal';
import { SHORTCUT_GROUPS, type ShortcutRow } from './shortcuts';
import './shortcutsHelp.css';

export interface ShortcutsHelpModalProps {
  open: boolean;
  onClose: () => void;
}

function isChordRow(row: ShortcutRow): boolean {
  return row.keys.length === 2 && row.keys.every((key) => /^[a-z]$/i.test(key));
}

export function ShortcutsHelpModal({ open, onClose }: ShortcutsHelpModalProps) {
  if (!open) return null;

  return (
    <Modal
      open
      onClose={onClose}
      label="键盘快捷键"
      overlayClassName="ao-shortcuts-help-overlay"
      dialogClassName="ao-shortcuts-help-dialog"
      overlayTestId="shortcuts-help-overlay"
      testId="shortcuts-help-modal"
    >
      <div className="ao-shortcuts-help" data-testid="shortcuts-help">
        <header className="ao-shortcuts-help-header">
          <div className="ao-shortcuts-help-heading">
            <h2 className="ao-shortcuts-help-title">键盘快捷键</h2>
            <p className="ao-shortcuts-help-subtitle">按 ? 随时打开；Esc 关闭</p>
          </div>
          <button
            type="button"
            className="ao-modal-close ao-shortcuts-help-close"
            aria-label="关闭快捷键帮助"
            title="关闭快捷键帮助"
            data-testid="shortcuts-help-close"
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>
        </header>
        <div className="ao-shortcuts-help-body" data-testid="shortcuts-help-body">
          {SHORTCUT_GROUPS.map((group) => (
            <section
              key={group.title}
              className="ao-shortcuts-help-group"
              aria-label={group.title}
              data-testid="shortcut-group"
            >
              <h3 className="ao-shortcuts-help-group-title">{group.title}</h3>
              <ul className="ao-shortcuts-help-list">
                {group.rows.map((row) => (
                  <li
                    key={`${group.title}-${row.label}`}
                    className="ao-shortcuts-help-row"
                    data-testid="shortcut-row"
                  >
                    <span className="ao-shortcuts-help-keys">
                      {row.keys.map((key, index) => (
                        <Fragment key={`${key}-${index}`}>
                          {index > 0 ? (
                            <span className="ao-shortcuts-help-sep" aria-hidden="true">
                              {isChordRow(row) ? '然后' : '+'}
                            </span>
                          ) : null}
                          <kbd className="ao-shortcuts-help-key" data-testid="shortcut-key">
                            {key}
                          </kbd>
                        </Fragment>
                      ))}
                    </span>
                    <span className="ao-shortcuts-help-label">{row.label}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </Modal>
  );
}
