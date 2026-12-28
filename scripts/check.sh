#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."

fail=0

if command -v python3 >/dev/null 2>&1; then
  # Compile in memory instead of py_compile: py_compile writes .pyc next to the
  # sources (or under PYTHONPYCACHEPREFIX), which fails on read-only checkouts
  # and in restricted sandboxes whose cache prefix is not writable.
  python3 - bridge.py terminal.py local_agents.py updater.py missions.py workflow.py delivery.py verification.py execution.py evidence.py pricing.py runner.py agentdb.py data_governance.py native_coder.py clawchat_migrate.py agent_office_connect.py code_workspace.py people_bindings.py orchestration.py api_contracts.py machine_migration.py timeline.py log_events.py scripts/render-svg.py examples/ecommerce-ops/server.py <<'PY'
import sys

failed = []
for name in sys.argv[1:]:
    try:
        compile(open(name, "r", encoding="utf-8").read(), name, "exec")
    except (OSError, SyntaxError, ValueError) as exc:
        failed.append("%s: %s" % (name, exc))
if failed:
    print("\n".join(failed))
    sys.exit(1)
PY
  echo "OK  bridge.py / local_agents.py / runner.py / agentdb.py / missions.py / verification.py / execution.py / evidence.py / ClawChat and Code Workspace syntax"
else
  echo "SKIP python3"
fi

NODE=""
if command -v node >/dev/null 2>&1; then
  NODE=$(command -v node)
elif [ -x "$HOME/.local/bin/node" ]; then
  NODE="$HOME/.local/bin/node"
  export PATH="$HOME/.local/bin:$PATH"
fi
if [ -n "$NODE" ]; then
  for f in src/*.js; do
    "$NODE" --check "$f"
    echo "OK  $f syntax"
  done
else
  echo "SKIP node (JS syntax checks need Node.js; the app itself has no Node runtime dependency)"
fi

required=(
  index.html styles.css trace.css hiring.css external.css theme.css company.css update.css missions.css features.css memory.css usage.css code-workspace.css ai-setup.css logos.css mission-live.css demo-mode.css apple-ui.css favicon.svg favicon.ico site.webmanifest sw.js starring.html starring.css workbench.html workbench.css work.html board.html work.css session.html session.css team.html src/starring.js src/starring-model.js src/work.js src/session.js vendor/xterm/xterm.js vendor/xterm/xterm.css vendor/xterm/addon-fit.js
  start.sh update.sh serve.py runner.py session_host.py agent_sessions.py project_config.py agentdb.py native_coder.py scripts/sync-local.sh scripts/check-lines.sh scripts/orchctl.py scripts/browser_suite.py scripts/global-check.sh scripts/deep-check.sh scripts/basic-functional-check.sh scripts/release-gate.sh bridge.py log_events.py local_agents.py updater.py missions.py workflow.py verification.py execution.py evidence.py pricing.py ocr_vision.swift clawchat_migrate.py agent_office_connect.py migrate-clawchat.sh README.md README.en.md LICENSE CONTRIBUTING.md
  CODE_OF_CONDUCT.md SECURITY.md CHANGELOG.md VERSION
  extension_runtime.py competitor_radar.py tests/test_extension_runtime.py tests/test_competitor_radar.py tests/test_workflow_retry.py docs/COMPETITOR_RADAR.md docs/evidence/competitor-radar-live-2026-12-19.md web/tests/e2e/real-bridge-workflows.mjs web/tests/e2e/real-bridge-radar.mjs
  src/data.js src/i18n.js src/sprites.js src/logos.js src/chat-ui.js src/memory.js src/usage.js src/code-workspace.js src/demo-mode.js src/onboarding.js src/engine.js src/fx.js src/trace.js
  src/hiring.js src/external.js src/company.js src/update.js src/ai-setup.js src/mission-live.js src/missions.js src/shell.js src/render.js src/main.js src/apple-ui.js
  missions.py tests/test_missions.py tests/test_context.py tests/test_isolation.py tests/test_runner.py
  dev-check.html dev-paths.html dev-consistency.html dev-actions.html dev-chat.html
  dev-fx.html dev-audit.html dev-tracelab.html dev-hiring.html dev-external.html
  dev-delegation.html dev-theme.html dev-company.html dev-i18n.html dev-merge-e2e.html
  dev-update.html dev-update-manual.html dev-missions.html dev-team.html dev-features.html dev-workbench-editor.html dev-usage.html dev-memory.html dev-code.html dev-ai-setup.html dev-mission-live.html dev-demo-mode.html dev-activity.html dev-guide.html dev-onboarding.html dev-performance.html dev-brand.html dev-work-board.html dev-session.html
  code_workspace.py terminal.py tests/test_local_agents.py tests/test_quickstart.py tests/test_workbench.py tests/test_work_board.py tests/test_terminal.py tests/test_bridge.py tests/test_bridge_paths.py tests/test_global_check.py tests/test_updater.py tests/test_verification.py tests/test_execution.py tests/test_evidence.py tests/test_pricing.py tests/test_agent_connect.py tests/test_clawchat_migrate.py tests/test_people_bindings.py tests/test_orchestration.py tests/test_orch_plan.py tests/test_native_coder.py tests/test_apple_ui.py providers.example.json docs/CLAWCHAT_MIGRATION.md docs/CODE_WORKSPACE.md docs/FUNCTIONAL_TEST.md docs/DELIVERY_GATES.md docs/ORCHESTRATION.md docs/PRODUCT_STRATEGY.md docs/WORKBENCH.md docs/APPLE_UI_REDESIGN.md docs/OPEN_WORK.md docs/UI_DIRECTION.md
  assets/logos/openai.svg assets/logos/claude.svg assets/logos/workbuddy.svg assets/logos/doubao-mark.svg
  assets/brand/agent-office-mark.svg assets/brand/agent-office-favicon.svg assets/brand/agent-office-logo.svg assets/brand/agent-office-social.svg
  assets/brand/agent-office-app-icon.svg assets/brand/agent-office-touch.svg assets/brand/agent-office-maskable.svg
  assets/brand/favicon-16.png assets/brand/favicon-32.png assets/brand/favicon-48.png assets/brand/favicon.ico assets/brand/apple-touch-icon.png
  assets/brand/icon-192.png assets/brand/icon-512.png assets/brand/icon-maskable-512.png assets/brand/icon-256.png assets/brand/og-image.png
  assets/brand/agent-office-logo.png assets/brand/AppIcon.icns assets/brand/icon.iconset/icon_16x16.png scripts/build-icons.sh scripts/render-svg.py scripts/install-macos-icon.sh tests/test_branding.py tests/test_starring.py tests/test_shop_ops.py tests/test_workflow.py tests/test_delivery.py tests/test_promo_media.py docs/DELIVERY.md docs/GLOBAL_CHECK.md docs/BRAND.md docs/STAR_RING.md docs/WORKFLOW.md docs/media/agent-office-10s.mp4 docs/media/agent-office-10s-poster.jpg examples/ecommerce-ops/README.md examples/ecommerce-ops/server.py examples/ecommerce-ops/index.html examples/ecommerce-ops/shop.css examples/ecommerce-ops/shop.js examples/ecommerce-ops/start.sh docs/SESSION_HOST.md docs/ENTRY_SWITCH.md docs/AGENT_SESSIONS.md docs/PROJECT_CONFIG.md checkpoints.py health_check.py run_stream.py multi_repo.py pr_watch.py scripts/verify-data.py tests/test_checkpoints.py tests/test_run_goals.py tests/test_health_check.py tests/test_data_health_api.py tests/test_data_health_depth.py tests/test_run_stream.py tests/test_group_liveness.py tests/test_multi_repo.py tests/test_pr_watch.py tests/test_log_events.py docs/CHECKPOINTS.md docs/RUN_GOALS.md docs/DATA_VALIDATION.md docs/EVENT_STREAM.md docs/MULTI_REPO.md docs/PR_WATCH.md docs/WORKFLOWS.md docs/WORKBENCH_IN_WORKSPACE.md docs/GITHUB_ISSUES.md docs/AUTOMATIONS.md docs/EXTENSIONS.md docs/API_CONTRACTS.md docs/MIGRATION.md docs/TIMELINE.md docs/TIMELINE_REDESIGN.md docs/ECOSYSTEM.md docs/OVERNIGHT_20261216_PLAN.md workflows.py github_issues.py automations.py extensions.py api_contracts.py machine_migration.py timeline.py tests/test_workflows.py tests/test_workbench_session_host.py tests/test_multi_repo_pr_rollup.py tests/test_pr_watch_webhook.py tests/test_github_issues.py tests/test_s6_automations.py tests/test_s6_extensions.py tests/test_api_contracts.py tests/test_workbench_terminal_compat.py tests/test_multi_repo_folder_diff.py tests/test_resource_cleanup_policy.py tests/test_workflow_branching.py tests/test_workflow_pr_trigger.py tests/test_migration.py tests/test_remote_placement.py tests/test_timeline.py web/tests/e2e/real-bridge-timeline.mjs web/tests/e2e/real-bridge-ecosystem.mjs docs/ARCHITECTURE.md docs/LAYOUT.md docs/MCP.md docs/AI_SETUP.md docs/PAIRING.md docs/PROVIDERS.md docs/TASK_DELEGATION.md docs/COMPANY_OS.md docs/MISSIONS.md docs/UPGRADING.md docs/EVENT_PROTOCOL.md docs/ROADMAP.md docs/TRENDS.md docs/CHAT_UI.md docs/MEMORY.md docs/USAGE.md docs/VERIFICATION.md docs/VALIDATION_1.27.md docs/ANIMATION.md docs/GUIDE.md docs/ACCEPTANCE.md retention.py tests/test_retention.py docs/RETENTION.md agent_chat.py agent_chat_host.py tests/test_agent_chat.py docs/AGENT_SESSION_API.md docs/WORKBENCH_MAIN_SESSION_STRATEGY.md docs/MAIN_SESSION.md web/tests/e2e/real-bridge-main-session.mjs retention_service.py tests/test_retention_service.py queue_delivery.py tests/test_queue_delivery.py mcp_runtime.py plugins.py tests/test_mcp_runtime.py tests/test_plugins.py web/scripts/a11y-audit.mjs web/scripts/perf-budget.mjs agent_permissions.py provider_setup.py tests/test_agent_permissions.py tests/test_provider_setup.py tests/test_agent_readiness.py docs/ORCA_PARITY_CHECKLIST.md web/src/components/mainsession/PermissionPolicyModal.tsx web/src/components/mainsession/PermissionAuditPanel.tsx session_workers.py tests/test_session_workers.py docs/research/GITHUB_BENCHMARK_WORKERS.md web/src/components/mainsession/MainSessionWorkerBar.tsx web/src/components/mainsession/WorkerDetailDrawer.tsx web/src/components/mainsession/WorkerDispatchPanel.tsx web/src/components/mainsession/workerUtils.ts web/src/components/mainsession/workerDetailUtils.ts web/src/components/mainsession/workerDispatchUtils.ts session_files.py tests/test_session_files.py docs/research/GITHUB_BENCHMARK_FILES_TERMINAL.md web/src/components/mainsession/MainSessionFilesPanel.tsx web/src/components/mainsession/MainSessionTerminalPanel.tsx web/src/components/mainsession/sessionFilesUtils.ts web/src/components/mainsession/terminalPanelUtils.ts
)
for f in "${required[@]}"; do
  if [ ! -e "$f" ]; then
    echo "MISSING $f"
    fail=1
  fi
done

if [ ! -x update.sh ]; then
  echo "update.sh is not executable"
  fail=1
fi

if [ "$fail" -ne 0 ]; then
  echo "Repository check failed"
  exit 1
fi
echo "OK  required files present"
bash scripts/check-lines.sh
echo "Repository check complete."
