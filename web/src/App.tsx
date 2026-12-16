import { useEffect, useRef, useState } from 'react';
import { Composer } from './components/composer/Composer';
import type {
  ComposerPrefill,
  ComposerSendInput,
  CreateRunInput,
  MailboxReplyPrefill
} from './components/contracts';
import { Inspector } from './components/inspector/Inspector';
import { MailboxModal } from './components/mailbox/MailboxModal';
import { NewRunModal } from './components/newrun/NewRunModal';
import { QueuePanel } from './components/queue/QueuePanel';
import { RemoteHostsModal } from './components/remote/RemoteHostsModal';
import { SessionStream } from './components/stream/SessionStream';
import { WorkspaceHeader } from './components/shell/WorkspaceHeader';
import { StatusBar } from './components/shell/StatusBar';
import { WorkspaceSidebar } from './components/sidebar/WorkspaceSidebar';
import { useWorkspaceStore } from './store/workspaceStore';

export default function App() {
  const runs = useWorkspaceStore((s) => s.runs);
  const selectedRunId = useWorkspaceStore((s) => s.selectedRunId);
  const transcript = useWorkspaceStore((s) => s.transcript);
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const agents = useWorkspaceStore((s) => s.agents);
  const providers = useWorkspaceStore((s) => s.providers);
  const loadingRuns = useWorkspaceStore((s) => s.loadingRuns);
  const loadingTranscript = useWorkspaceStore((s) => s.loadingTranscript);
  const error = useWorkspaceStore((s) => s.error);
  const sending = useWorkspaceStore((s) => s.sending);
  const composerError = useWorkspaceStore((s) => s.composerError);
  const composerNotice = useWorkspaceStore((s) => s.composerNotice);
  const creating = useWorkspaceStore((s) => s.creating);
  const createError = useWorkspaceStore((s) => s.createError);
  const unreadCount = useWorkspaceStore((s) => s.unreadCount);
  const currentBridgeRunId = useWorkspaceStore((s) => s.currentBridgeRunId);
  const switchingPause = useWorkspaceStore((s) => s.switchingPause);
  const pausingRunId = useWorkspaceStore((s) => s.pausingRunId);

  const init = useWorkspaceStore((s) => s.init);
  const refreshAll = useWorkspaceStore((s) => s.refreshAll);
  const refreshTranscript = useWorkspaceStore((s) => s.refreshTranscript);
  const selectRun = useWorkspaceStore((s) => s.selectRun);
  const sendMessage = useWorkspaceStore((s) => s.sendMessage);
  const resolveGate = useWorkspaceStore((s) => s.resolveGate);
  const createRun = useWorkspaceStore((s) => s.createRun);
  const toggleRunPaused = useWorkspaceStore((s) => s.toggleRunPaused);
  const clearCreateError = useWorkspaceStore((s) => s.clearCreateError);

  const [newRunOpen, setNewRunOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [mailboxOpen, setMailboxOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [composerPrefill, setComposerPrefill] = useState<ComposerPrefill | null>(null);
  const prefillNonceRef = useRef(0);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') void refreshAll();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [refreshAll]);

  const selectedRun = transcript?.run ?? runs.find((row) => row.id === selectedRunId) ?? null;

  function openNewRun() {
    clearCreateError();
    setNewRunOpen(true);
  }

  function closeNewRun() {
    setNewRunOpen(false);
    clearCreateError();
  }

  async function handleCreate(input: CreateRunInput) {
    try {
      await createRun(input);
      setComposerPrefill(null);
      setNewRunOpen(false);
    } catch {
      // createError in the store renders inside the modal.
    }
  }

  async function handleSend(input: ComposerSendInput) {
    await sendMessage(input);
  }

  function handleMailboxReply(prefill: MailboxReplyPrefill) {
    setMailboxOpen(false);
    prefillNonceRef.current += 1;
    setComposerPrefill({ ...prefill, nonce: prefillNonceRef.current });
  }

  return (
    <div className="ao-app" data-testid="workspace-shell">
      <div className="ao-sidebar-slot">
        <WorkspaceSidebar
          runs={runs}
          workspaces={workspaces}
          selectedRunId={selectedRunId}
          currentBridgeRunId={currentBridgeRunId}
          loading={loadingRuns}
          onSelectRun={(runId) => {
            setComposerPrefill(null);
            setSidebarOpen(false);
            void selectRun(runId);
          }}
          onNewRun={openNewRun}
          mobileOpen={sidebarOpen}
          onCloseMobile={() => setSidebarOpen(false)}
        />
      </div>
      <main className="ao-main">
        <WorkspaceHeader
          run={selectedRun}
          transcript={transcript}
          loading={loadingTranscript}
          onToggleSidebar={() => setSidebarOpen((open) => !open)}
          onNewRun={openNewRun}
          onRefresh={() => {
            void refreshAll();
          }}
          onOpenMailbox={() => setMailboxOpen(true)}
          onOpenRemote={() => setRemoteOpen(true)}
          onOpenInspector={() => setInspectorOpen(true)}
          unreadCount={unreadCount}
          pauseBusy={switchingPause && pausingRunId === selectedRun?.id}
          onTogglePause={
            selectedRun
              ? () => {
                  void toggleRunPaused(selectedRun.id);
                }
              : undefined
          }
        />
        <div className="ao-content">
          <section className="ao-center" aria-label="会话与执行流">
            <QueuePanel transcript={transcript} />
            <SessionStream
              transcript={transcript}
              loading={loadingTranscript}
              error={error}
              onRetry={() => {
                void refreshTranscript(true);
              }}
              onResolveGate={resolveGate}
            />
            <Composer
              transcript={transcript}
              sending={sending}
              error={composerError}
              notice={composerNotice}
              onSend={handleSend}
              prefill={composerPrefill}
              onClearPrefill={() => setComposerPrefill(null)}
            />
          </section>
          {inspectorOpen ? (
            <button
              className="ao-inspector-backdrop"
              type="button"
              aria-label="关闭审查面板"
              title="关闭审查面板"
              onClick={() => setInspectorOpen(false)}
            />
          ) : null}
          <div
            className={`ao-inspector-slot${inspectorOpen ? ' is-mobile-open' : ''}`}
            data-testid="inspector-slot"
          >
            <button
              className="ao-inspector-mobile-close"
              type="button"
              aria-label="关闭审查面板"
              title="关闭审查面板"
              onClick={() => setInspectorOpen(false)}
            >
              <span aria-hidden="true">×</span>
            </button>
            <Inspector transcript={transcript} />
          </div>
        </div>
        <StatusBar run={selectedRun} transcript={transcript} error={error} />
      </main>
      <NewRunModal
        open={newRunOpen}
        workspaces={workspaces}
        agents={agents}
        providers={providers}
        creating={creating}
        error={createError}
        onClose={closeNewRun}
        onCreate={handleCreate}
      />
      <RemoteHostsModal
        open={remoteOpen}
        workspaces={workspaces}
        onClose={() => setRemoteOpen(false)}
      />
      <MailboxModal
        open={mailboxOpen}
        runs={runs}
        selectedRunId={selectedRunId}
        onSelectRun={(runId) => {
          setComposerPrefill(null);
          setMailboxOpen(false);
          void selectRun(runId, true);
        }}
        onClose={() => setMailboxOpen(false)}
        onReply={handleMailboxReply}
      />
    </div>
  );
}
