import { useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { RemoteHostsModalProps } from '../contracts';
import { Modal } from '../modal/Modal';
import { HostsPanel } from './HostsPanel';
import { PairingDevicesPanel } from './PairingDevicesPanel';
import { ProjectSetupsPanel } from './ProjectSetupsPanel';
import { WorkerPlacementPanel } from './WorkerPlacementPanel';
import './remote.css';

type RemoteTab = 'hosts' | 'pairing' | 'setups' | 'placement';

const TABS: ReadonlyArray<{ key: RemoteTab; label: string }> = [
  { key: 'hosts', label: '主机' },
  { key: 'pairing', label: '配对与设备' },
  { key: 'setups', label: '项目 Setup' },
  { key: 'placement', label: 'Worker 放置' }
];

export function RemoteHostsModal({ open, workspaces, onClose }: RemoteHostsModalProps) {
  const [activeTab, setActiveTab] = useState<RemoteTab>('hosts');
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  if (!open) return null;

  const tabId = (key: RemoteTab) => `${baseId}-tab-${key}`;
  const panelId = (key: RemoteTab) => `${baseId}-panel-${key}`;

  function handleTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = TABS.length - 1;
    if (nextIndex < 0) return;
    event.preventDefault();
    const nextTab = TABS[nextIndex];
    setActiveTab(nextTab.key);
    tabRefs.current[nextIndex]?.focus();
  }

  return (
    <Modal
      open
      onClose={onClose}
      labelledBy={titleId}
      initialFocusRef={closeButtonRef}
      overlayClassName="ao-remote-overlay"
      dialogClassName="ao-remote-modal ao-modal--xl"
      overlayTestId="remote-hosts-overlay"
      testId="remote-hosts-modal"
    >
      <header className="ao-remote-header">
        <div className="ao-remote-header-copy">
          <h2 id={titleId}>主机、配对与放置</h2>
          <p>管理本机与已配对主机、一次性配对码、设备审批、项目 Setup 与 Worker 放置能力。</p>
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          className="ao-remote-close"
          aria-label="关闭主机与配对面板"
          title="关闭主机与配对面板"
          data-testid="remote-hosts-close"
          onClick={onClose}
        >
          ×
        </button>
      </header>

      <div className="ao-remote-tabs" role="tablist" aria-label="主机管理视图">
        {TABS.map((tab, index) => {
          const selected = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              ref={(element) => {
                tabRefs.current[index] = element;
              }}
              id={tabId(tab.key)}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={panelId(tab.key)}
              tabIndex={selected ? 0 : -1}
              className={`ao-remote-tab${selected ? ' is-selected' : ''}`}
              onClick={() => setActiveTab(tab.key)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="ao-remote-body">
        <HostsPanel
          active={activeTab === 'hosts'}
          panelId={panelId('hosts')}
          tabId={tabId('hosts')}
        />
        <PairingDevicesPanel
          active={activeTab === 'pairing'}
          panelId={panelId('pairing')}
          tabId={tabId('pairing')}
        />
        <ProjectSetupsPanel
          active={activeTab === 'setups'}
          panelId={panelId('setups')}
          tabId={tabId('setups')}
          workspaces={workspaces}
        />
        <WorkerPlacementPanel
          active={activeTab === 'placement'}
          panelId={panelId('placement')}
          tabId={tabId('placement')}
        />
      </div>
    </Modal>
  );
}
