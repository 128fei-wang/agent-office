#!/usr/bin/env python3
"""Default multi-agent task execution standard for Agent Office.

This module encodes the v2.0 workflow as deterministic mission metadata:
G0-G8 task stages, task cards, a contract, write ownership, waves, an
independent verifier assignment, permission levels and gates.

It does not call a model and does not execute generated code. The bridge uses
it to build task prompts and to attach verifier identity to evidence; the UI
uses it to show where a mission is in the standard.
"""
from __future__ import annotations

import datetime

WORKFLOW_ID = "multi-agent-v2"
WORKFLOW_VERSION = "2.0"
NAME_ZH = "多 Agent 标准工作流"
NAME_EN = "Multi-Agent Standard Workflow"
DEFAULT_ON = True
MAX_WAVE_SIZE = 5

LIMITS = {
    "maxSteps": 20,
    "maxToolCalls": 30,
    "maxMinutes": 10,
    "maxRetries": 2,
}

PERMISSIONS = {
    "A": {
        "zh": "自主：读取任务资料、写本任务交付物、运行本地只读检查与测试",
        "en": "Autonomous: read task inputs, write this task's deliverables, run local read-only checks and tests",
    },
    "B": {
        "zh": "确认：安装依赖、修改共享配置、删除文件、发布、产生费用；必须走老板审批",
        "en": "Confirm: install dependencies, change shared config, delete files, publish, spend money; requires boss approval",
    },
    "C": {
        "zh": "禁止：支付/转账、外泄密钥、绕过审批、批量骚扰、未授权扫描",
        "en": "Forbidden: payments/transfers, leaking secrets, bypassing approvals, mass harassment, unauthorized scanning",
    },
}

STAGES = [
    {"id": "G0", "titleZh": "立项", "titleEn": "Intake",
     "gateZh": "任务卡五要素齐全、验收可执行", "gateEn": "Task card complete; acceptance is executable"},
    {"id": "G1", "titleZh": "侦察", "titleEn": "Recon",
     "gateZh": "未知项清零或列为假设 + 验证方式", "gateEn": "Unknowns closed or listed as assumptions with checks"},
    {"id": "G2", "titleZh": "拆解", "titleEn": "Decompose",
     "gateZh": "纵向切片、无文件重叠、依赖无环", "gateEn": "Vertical slices, no file overlap, acyclic deps"},
    {"id": "G3", "titleZh": "契约", "titleEn": "Contract",
     "gateZh": "接口/数据/所有权/测试入口/依赖/非目标", "gateEn": "Interfaces, data, ownership, tests, deps, non-goals"},
    {"id": "G4", "titleZh": "排波次", "titleEn": "Waves",
     "gateZh": "DAG、同波互不依赖、单波 ≤ 5", "gateEn": "DAG, independent within a wave, ≤ 5 per wave"},
    {"id": "G5", "titleZh": "分工隔离", "titleEn": "Isolation",
     "gateZh": "文件所有权无重叠，Worker 隔离施工", "gateEn": "No ownership overlap; workers isolated"},
    {"id": "G6", "titleZh": "施工", "titleEn": "Build",
     "gateZh": "实现 + 本单元验收，完成后不自行合并", "gateEn": "Implement + unit acceptance; no self-merge"},
    {"id": "G7", "titleZh": "验收", "titleEn": "Verify",
     "gateZh": "独立 Verifier 逐条验收，不能是作者", "gateEn": "Independent verifier, never the author"},
    {"id": "G8", "titleZh": "收尾", "titleEn": "Close",
     "gateZh": "文档/CHANGELOG/清理/最终报告/复盘", "gateEn": "Docs, changelog, cleanup, final report, retro"},
]
STAGE_BY_ID = {row["id"]: row for row in STAGES}
SYSTEM_STAGE_IDS = ("G2", "G3", "G4", "G5")

TASK_STAGES = {
    "requirements": ["G0", "G1"],
    "coordination": ["G2", "G3", "G4", "G5"],
    "qa": ["G7"],
    "launch": ["G8"],
}
DEFAULT_TASK_STAGE = ["G6"]

TASK_SCOPES = {
    "requirements": "需求边界、验收标准、非目标与未知项清单",
    "design": "信息架构、关键流程、界面方案与设计说明",
    "build": "后端/领域逻辑、数据模型、API、权限与审计实现",
    "build-ui": "前端页面、组件、样式、交互状态与 API 对接",
    "build-deploy": "启动脚本、依赖、docker-compose、部署模板、README 与测试入口",
    "content": "文案、内容稿、术语表与渠道素材",
    "video": "脚本、分镜、演示素材与素材清单",
    "qa": "验收矩阵、缺陷、回归结果与测试证据（对其他任务只读）",
    "launch": "发布清单、指标看板、回滚方案与最终报告",
    "coordination": "契约、决策记录、风险清单、波次与覆盖报告",
}
STANDBY_SCOPE = "环境预检、风险记录与补救方案（只读巡检，不修改其他任务交付物）"

FORBIDDEN_FILES = [
    "~/.agent-office/providers.json",
    "~/.agent-office/bridge-state.json",
    "~/.agent-office/missions.json",
    ".env",
    "id_rsa",
    "API keys or tokens in any deliverable",
]

STOP_CONDITIONS = [
    "契约需要推翻重写",
    "验收标准本身不成立",
    "改动范围超出任务卡 50%",
    "连续两波未通过门禁",
]

DEFAULT_NON_GOALS = "不修改任务卡外的文件；不扩展未列入任务卡的功能；不代替老板做花费、拍板、登录或授权决定。"


def _clip(value, limit=600):
    text = str(value or "").strip()
    return text[:limit]


def _list(value, limit=20):
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if str(item).strip()][:limit]


def _title(task_or_stage, field="titleZh"):
    return str(task_or_stage.get(field) or task_or_stage.get("titleEn") or "")


def stages_for_key(key):
    return list(TASK_STAGES.get(key or "", DEFAULT_TASK_STAGE))


def primary_stage(key):
    rows = stages_for_key(key)
    return rows[0] if rows else "G6"


def stage_label(stages):
    ids = [str(item) for item in (stages or [])]
    if not ids:
        return "G6 施工", "G6 Build"
    if len(ids) == 1:
        row = STAGE_BY_ID.get(ids[0]) or {}
        return ids[0] + " " + str(row.get("titleZh") or ""), ids[0] + " " + str(row.get("titleEn") or "")
    return (
        ids[0] + "–" + ids[-1] + " " + "、".join(str((STAGE_BY_ID.get(i) or {}).get("titleZh") or "") for i in ids),
        ids[0] + "–" + ids[-1] + " " + "/".join(str((STAGE_BY_ID.get(i) or {}).get("titleEn") or "") for i in ids),
    )


def _member_name(member):
    return str((member or {}).get("titleZh") or (member or {}).get("name") or (member or {}).get("id") or "")


def _pick_verifier(mission, task):
    assignee = str(task.get("assigneeId") or "")
    members = [m for m in (mission.get("members") or []) if m.get("id")]
    others = [m for m in members if str(m.get("id")) != assignee]
    if not others:
        return {
            "id": "system", "name": "系统独立校验", "role": "system",
            "independent": True,
        }
    preferred = ["chief", "product", "design", "engineer"] if task.get("key") == "qa" else ["qa", "chief", "product", "design"]
    picked = None
    for role in preferred:
        picked = next((m for m in others if m.get("role") == role), None)
        if picked:
            break
    picked = picked or others[0]
    return {
        "id": picked.get("id"), "name": _member_name(picked),
        "role": picked.get("role") or "",
        "independent": str(picked.get("id")) != assignee,
    }


def _inputs_for(mission, task, by_id):
    rows = []
    if task.get("key") == "requirements":
        rows.append("任务目标：" + _clip(mission.get("description"), 260))
        rows.append("验收标准：" + _clip(mission.get("acceptance"), 180))
        artifact_count = len(mission.get("artifactIds") or [])
        if artifact_count:
            rows.append("已有资料：%d 个文件" % artifact_count)
    else:
        deps = [by_id.get(dep) for dep in task.get("deps") or []]
        labels = [_clip(item.get("title"), 60) for item in deps if item]
        rows.append("依赖 " + ("、".join(labels) if labels else "无"))
        rows.append("任务目标：" + _clip(mission.get("description"), 220))
    return rows


def task_card(mission, task, by_id=None):
    by_id = by_id or {t.get("id"): t for t in mission.get("tasks") or []}
    non_goals = _clip((mission.get("charter") or {}).get("nonGoals") or mission.get("nonGoals") or DEFAULT_NON_GOALS, 500)
    stages = stages_for_key(task.get("key"))
    label_zh, label_en = stage_label(stages)
    return {
        "version": "1.0",
        "stage": stages[0] if stages else "G6",
        "stages": stages,
        "stageLabelZh": label_zh,
        "stageLabelEn": label_en,
        "goal": _clip(task.get("title"), 160) + "：" + _clip(task.get("brief"), 360),
        "inputs": _inputs_for(mission, task, by_id),
        "outputs": [
            _clip(task.get("deliverable"), 120) or "可下载交付文件",
            "验收证据：文件 / 命令 / 结果",
        ],
        "permissions": {
            "A": PERMISSIONS["A"]["zh"],
            "B": PERMISSIONS["B"]["zh"],
            "C": PERMISSIONS["C"]["zh"],
        },
        "successCriteria": _clip(task.get("acceptance"), 500) or _clip(mission.get("acceptance"), 500),
        "nonGoals": non_goals,
        "stopConditions": list(STOP_CONDITIONS),
    }


def ownership_for(task):
    key = task.get("key") or "standby"
    scope = TASK_SCOPES.get(key)
    if not scope:
        # Standby tasks are added per idle agent. Two agents can share the same
        # standby title, so include the task key to keep ownership scopes
        # unique; otherwise the workflow's own ownership gate blocks a valid
        # mission.
        scope = (STANDBY_SCOPE + " · " +
                 _clip(task.get("title") or task.get("id") or key, 80) +
                 " [" + key + "]")
    return {
        "scope": scope,
        "sharedFiles": [],
        "sharedPolicy": "共享文件（README、CHANGELOG、配置、锁文件）只能由协调/发布任务修改；其他任务先报告。",
        "forbidden": list(FORBIDDEN_FILES),
    }


def _depths(tasks):
    by_id = {str(t.get("id")): t for t in tasks}
    wave = {}
    visiting = set()
    cycle = set()

    def depth(task_id):
        if task_id in wave:
            return wave[task_id]
        if task_id in visiting:
            cycle.add(task_id)
            return 1
        visiting.add(task_id)
        deps = [str(d) for d in (by_id.get(task_id, {}).get("deps") or []) if str(d) in by_id]
        value = 1
        for dep in deps:
            value = max(value, depth(dep) + 1)
        visiting.discard(task_id)
        wave[task_id] = value
        return value

    for task in tasks:
        depth(str(task.get("id")))
    return wave, sorted(cycle)


def assign_waves(tasks):
    """Return (wave_by_id, waves, cyclic, split)."""
    by_id = {str(t.get("id")): t for t in tasks}
    wave, cyclic = _depths(tasks)
    split = False

    # Enforce the standard's "≤ 5 tasks per wave". A larger wave is split into
    # serial chunks by adding dependencies from the previous chunk.
    for _ in range(3):
        groups = {}
        for task in tasks:
            groups.setdefault(wave.get(str(task.get("id")), 1), []).append(task)
        oversized = [items for _, items in sorted(groups.items()) if len(items) > MAX_WAVE_SIZE]
        if not oversized:
            break
        split = True
        for items in oversized:
            for index in range(MAX_WAVE_SIZE, len(items), MAX_WAVE_SIZE):
                previous = [str(t.get("id")) for t in items[index - MAX_WAVE_SIZE:index]]
                for task in items[index:index + MAX_WAVE_SIZE]:
                    deps = list(task.get("deps") or [])
                    for dep in previous:
                        if dep not in deps and dep != task.get("id"):
                            deps.append(dep)
                    task["deps"] = deps
        wave, cyclic = _depths(tasks)

    groups = {}
    for task in tasks:
        groups.setdefault(wave.get(str(task.get("id")), 1), []).append(task)
    waves = []
    for index in sorted(groups):
        items = sorted(groups[index], key=lambda t: tasks.index(t))
        waves.append({
            "index": index,
            "taskIds": [t.get("id") for t in items],
            "taskKeys": [t.get("key") for t in items],
            "size": len(items),
        })
    return wave, waves, cyclic, split


def _contract(mission, tasks):
    by_id = {t.get("id"): t for t in tasks}
    wave_by_id, waves, cyclic, split = assign_waves(tasks)
    ownership = []
    for task in tasks:
        verifier = task.get("verifier") or _pick_verifier(mission, task)
        ownership.append({
            "taskId": task.get("id"),
            "key": task.get("key"),
            "role": task.get("role"),
            "assigneeId": task.get("assigneeId"),
            "assigneeName": task.get("assigneeName"),
            "scope": (task.get("ownership") or ownership_for(task)).get("scope"),
            "verifierId": verifier.get("id"),
            "verifierName": verifier.get("name"),
            "wave": wave_by_id.get(str(task.get("id")), 1),
        })
    return {
        "id": "contract-" + str(mission.get("id") or "mission"),
        "version": "1.0",
        "standard": {"id": WORKFLOW_ID, "version": WORKFLOW_VERSION},
        "createdAt": datetime.date.today().isoformat(),
        "objective": _clip(mission.get("description"), 1200),
        "acceptance": _clip(mission.get("acceptance"), 800),
        "nonGoals": _clip((mission.get("charter") or {}).get("nonGoals") or DEFAULT_NON_GOALS, 800),
        "interfaces": [
            "任务之间通过任务产物、任务群消息和决策记录交接；默认不共享运行中的进程状态。",
            "外部副作用（发布、改配置、花钱、登录、授权）必须先过老板门禁。",
        ],
        "dataModel": "任务卡 + 交付文件 + 验收证据 + 审计事件；密钥不进入任务、提示词或交付物。",
        "fileOwnership": ownership,
        "naming": "任务使用 key + taskId；交付文件使用可读名称；证据保留 SHA-256。",
        "testEntry": "每个任务先跑本单元验收；G7 由独立 Verifier 复核全量验收矩阵。",
        "dependencyChanges": "默认不新增依赖；确需新增时列入契约并走 B 档确认。",
        "waves": waves,
        "wavePolicy": "同一波任务互不依赖、文件所有权不重叠；单波最多 %d 个；每波结束做合并与全量验证。" % MAX_WAVE_SIZE,
        "stopConditions": list(STOP_CONDITIONS),
        "cyclicDependencies": cyclic,
        "waveSplit": split,
        "changeLog": [{
            "version": "1.0",
            "date": datetime.date.today().isoformat(),
            "change": "任务创建时由系统生成",
            "approvedBy": "system",
        }],
    }


def _stage_tasks(mission):
    tasks = mission.get("tasks") or []
    mapping = {stage["id"]: [] for stage in STAGES}
    for task in tasks:
        for stage_id in stages_for_key(task.get("key")):
            if stage_id in mapping:
                mapping[stage_id].append(task.get("id"))
    return mapping


def _combine_task_status(tasks, system=False):
    if system:
        return "done"
    if not tasks:
        return "pending"
    statuses = [str(t.get("status") or "queued") for t in tasks]
    if "blocked" in statuses:
        return "blocked"
    if all(item == "done" for item in statuses):
        return "done"
    if any(item == "in_progress" for item in statuses):
        return "running"
    if any(item == "review" for item in statuses):
        return "review"
    return "pending"


def _stage_rows(mission):
    tasks = mission.get("tasks") or []
    by_id = {t.get("id"): t for t in tasks}
    mapping = _stage_tasks(mission)
    rows = []
    for stage in STAGES:
        ids = mapping.get(stage["id"]) or []
        system = stage["id"] in SYSTEM_STAGE_IDS
        status = _combine_task_status([by_id[i] for i in ids if i in by_id], system=system)
        rows.append({
            "id": stage["id"],
            "titleZh": stage["titleZh"],
            "titleEn": stage["titleEn"],
            "gateZh": stage["gateZh"],
            "gateEn": stage["gateEn"],
            "system": system,
            "status": status,
            "taskIds": ids,
        })
    return rows


def _wave_rows(mission, stages):
    by_id = {t.get("id"): t for t in mission.get("tasks") or []}
    stored = ((mission.get("workflow") or {}).get("waves") or [])
    rows = []
    for wave in stored:
        ids = [i for i in wave.get("taskIds") or [] if i in by_id]
        tasks = [by_id[i] for i in ids]
        rows.append({
            "index": wave.get("index"),
            "taskIds": ids,
            "taskKeys": wave.get("taskKeys") or [],
            "size": len(ids),
            "status": _combine_task_status(tasks),
        })
    return rows


def _gate(stage_id, rows, stage_by_id, detail="", status=None):
    row = stage_by_id.get(stage_id) or {}
    base = next((item for item in rows if item["id"] == stage_id), {})
    return {
        "id": stage_id,
        "titleZh": row.get("titleZh", ""),
        "titleEn": row.get("titleEn", ""),
        "gateZh": row.get("gateZh", ""),
        "gateEn": row.get("gateEn", ""),
        "status": status or base.get("status", "pending"),
        "detail": detail,
    }


def _gates(mission, stages):
    workflow = mission.get("workflow") or {}
    contract = workflow.get("contract") or {}
    tasks = mission.get("tasks") or []
    by_id = {t.get("id"): t for t in tasks}
    mapping = _stage_tasks(mission)
    stage_by_id = STAGE_BY_ID
    gates = []

    card_ok = all(
        (t.get("taskCard") or {}).get("goal") and (t.get("taskCard") or {}).get("successCriteria")
        and (t.get("taskCard") or {}).get("inputs") and (t.get("taskCard") or {}).get("outputs")
        for t in tasks
    )
    gates.append(_gate("G0", stages, stage_by_id, "任务卡覆盖 %d/%d" % (
        sum(1 for t in tasks if t.get("taskCard")), len(tasks)), "passed" if card_ok else "pending"))

    requirements = [by_id[i] for i in mapping.get("G1") or [] if i in by_id]
    gates.append(_gate("G1", stages, stage_by_id, "需求边界任务：%s" % (
        _combine_task_status(requirements)), _combine_task_status(requirements)))

    acceptance_ok = all(t.get("acceptance") and t.get("deliverable") for t in tasks)
    gates.append(_gate("G2", stages, stage_by_id, "拆解为 %d 个可独立验收单元" % len(tasks),
                       "passed" if acceptance_ok and len(tasks) >= 3 else "pending"))

    contract_ok = bool(contract.get("interfaces") and contract.get("dataModel")
                       and contract.get("fileOwnership") and contract.get("testEntry"))
    gates.append(_gate("G3", stages, stage_by_id, "契约 v%s" % contract.get("version", "—"),
                       "passed" if contract_ok else "pending"))

    waves_ok = not contract.get("cyclicDependencies") and all(
        int(item.get("size") or 0) <= MAX_WAVE_SIZE for item in contract.get("waves") or [])
    gates.append(_gate("G4", stages, stage_by_id, "波次 %d；单波 ≤ %d；无环" % (
        len(contract.get("waves") or []), MAX_WAVE_SIZE), "passed" if waves_ok else "blocked"))

    ownership = contract.get("fileOwnership") or []
    scopes = [row.get("scope") for row in ownership if row.get("scope")]
    ownership_ok = bool(ownership) and len(scopes) == len(set(scopes))
    gates.append(_gate("G5", stages, stage_by_id, "所有权 %d 项，重叠 %d 项" % (
        len(scopes), len(scopes) - len(set(scopes))), "passed" if ownership_ok else "blocked"))

    gates.append(_gate("G6", stages, stage_by_id, "施工任务 %d 个" % len(mapping.get("G6") or [])))
    qa_tasks = [by_id[i] for i in mapping.get("G7") or [] if i in by_id]
    delivery = [
        t for t in tasks
        if t.get("key") not in ("qa", "coordination", "launch", "requirements")
    ]
    verifier_ids = {t.get("assigneeId") for t in qa_tasks if t.get("assigneeId")}
    authors = {t.get("assigneeId") for t in delivery if t.get("assigneeId")}
    independent = bool(qa_tasks) and bool(verifier_ids - authors)
    gates.append(_gate("G7", stages, stage_by_id, "独立 Verifier：%s" % (
        "是" if independent else "待补齐"), "passed" if independent and _combine_task_status(qa_tasks) == "done"
        else _combine_task_status(qa_tasks)))
    gates.append(_gate("G8", stages, stage_by_id, "发布与收尾"))

    return gates


def attach(mission, tasks):
    """Attach the v2.0 standard to a newly created mission.

    Safe to call more than once; task cards are rebuilt from the current task
    fields. The mission must already have members and assigned tasks.
    """
    tasks = tasks if tasks is not None else mission.get("tasks") or []
    wave_by_id, waves, cyclic, split = assign_waves(tasks)
    by_id = {t.get("id"): t for t in tasks}
    for task in tasks:
        stages = stages_for_key(task.get("key"))
        label_zh, label_en = stage_label(stages)
        task["stage"] = stages[0] if stages else "G6"
        task["stages"] = stages
        task["stageLabelZh"] = label_zh
        task["stageLabelEn"] = label_en
        task["wave"] = wave_by_id.get(str(task.get("id")), 1)
        task["taskCard"] = task_card(mission, task, by_id)
        task["ownership"] = ownership_for(task)
        verifier = _pick_verifier(mission, task)
        task["verifier"] = verifier
        task["verifierId"] = verifier.get("id")
        task["verifierName"] = verifier.get("name")
        task["verifierRole"] = verifier.get("role")
        task["verificationMode"] = "independent" if verifier.get("independent") else "author"
        task["workflowGate"] = stages[-1] if stages else "G6"

    contract = _contract(mission, tasks)
    mission["workflow"] = {
        "id": WORKFLOW_ID,
        "version": WORKFLOW_VERSION,
        "enabled": True,
        "default": DEFAULT_ON,
        "nameZh": NAME_ZH,
        "nameEn": NAME_EN,
        "mode": "multi-agent" if len(tasks) >= 3 and len(mission.get("members") or []) > 1 else "single-agent",
        "limits": dict(LIMITS),
        "permissions": {key: value["zh"] for key, value in PERMISSIONS.items()},
        "stages": _stage_rows(mission),
        "waves": waves,
        "waveSplit": split,
        "contract": contract,
        "attachedAt": datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
    }
    charter = mission.setdefault("charter", {})
    charter["workflow"] = {
        "id": WORKFLOW_ID,
        "version": WORKFLOW_VERSION,
        "contractId": contract["id"],
        "contractVersion": contract["version"],
        "default": DEFAULT_ON,
    }
    rules = mission.setdefault("rules", [])
    workflow_rules = [
        "默认执行标准：多 Agent 工作流 v2.0；任务卡、契约、波次与独立验收不可跳过。",
        "Worker 只修改任务卡范围内的文件；共享文件只能由协调/发布任务修改；完成后不自行合并。",
        "Verifier 不得是任务作者；验收结论只能是通过 / 有条件通过 / 不通过。",
        "单任务默认最多 20 步、30 次工具调用、10 分钟、2 次重试；超出即暂停并汇报。",
    ]
    for rule in workflow_rules:
        if rule not in rules:
            rules.append(rule)
    return mission["workflow"]


def refresh_task(mission, task):
    """Rebuild one task card/verifier after title, acceptance or assignee edits."""
    if not mission or not task or not (mission.get("workflow") or {}).get("enabled"):
        return task
    by_id = {t.get("id"): t for t in mission.get("tasks") or []}
    stages = stages_for_key(task.get("key"))
    label_zh, label_en = stage_label(stages)
    task["stage"] = stages[0] if stages else "G6"
    task["stages"] = stages
    task["stageLabelZh"] = label_zh
    task["stageLabelEn"] = label_en
    task["wave"] = (task.get("wave") or 1)
    task["taskCard"] = task_card(mission, task, by_id)
    task["ownership"] = ownership_for(task)
    verifier = _pick_verifier(mission, task)
    task["verifierId"] = verifier.get("id")
    task["verifierName"] = verifier.get("name")
    task["verifierRole"] = verifier.get("role")
    task["verificationMode"] = "independent" if verifier.get("independent") else "author"
    return task


def enrich_verification(mission, task, report):
    """Attach standard/verifier identity to a deterministic or manual report."""
    if not isinstance(report, dict):
        return report
    if not mission or not task or not (mission.get("workflow") or {}).get("enabled"):
        return report
    enriched = dict(report)
    verifier_id = task.get("verifierId") or "system"
    independent = str(verifier_id) != str(task.get("assigneeId") or "")
    enriched["workflow"] = {
        "standard": WORKFLOW_ID,
        "version": WORKFLOW_VERSION,
        "stage": task.get("stage") or "G6",
        "wave": task.get("wave") or 1,
        "authorId": task.get("assigneeId") or "",
        "authorName": task.get("assigneeName") or "",
        "verifierId": verifier_id,
        "verifierName": task.get("verifierName") or "系统独立校验",
        "independent": independent,
        "method": "deterministic-evidence",
        "taskCardVersion": (task.get("taskCard") or {}).get("version") or "1.0",
    }
    return enriched


def _mission_status(mission, stages):
    tasks = mission.get("tasks") or []
    statuses = [str(t.get("status") or "queued") for t in tasks]
    if "blocked" in statuses:
        return "blocked"
    if tasks and all(item == "done" for item in statuses):
        return "done"
    if any(item in ("in_progress", "review") for item in statuses):
        return "running"
    return "ready"


def validate(mission):
    tasks = mission.get("tasks") or []
    by_id = {t.get("id"): t for t in tasks}
    contract = ((mission.get("workflow") or {}).get("contract") or {})
    checks = []
    cards = sum(1 for t in tasks if (t.get("taskCard") or {}).get("goal")
                and (t.get("taskCard") or {}).get("successCriteria"))
    checks.append({"id": "task-cards", "ok": cards == len(tasks),
                   "detail": "%d/%d" % (cards, len(tasks))})
    cyclic = contract.get("cyclicDependencies") or []
    checks.append({"id": "acyclic", "ok": not cyclic, "detail": ",".join(cyclic) or "none"})
    sizes = [int(item.get("size") or 0) for item in contract.get("waves") or []]
    checks.append({"id": "wave-size", "ok": bool(sizes) and max(sizes) <= MAX_WAVE_SIZE,
                   "detail": "max=%s" % (max(sizes) if sizes else 0)})
    independent = sum(1 for t in tasks if str(t.get("verifierId") or "") != str(t.get("assigneeId") or ""))
    checks.append({"id": "independent-verifier", "ok": independent == len(tasks),
                   "detail": "%d/%d" % (independent, len(tasks))})
    scopes = [row.get("scope") for row in contract.get("fileOwnership") or [] if row.get("scope")]
    checks.append({"id": "ownership", "ok": bool(scopes) and len(scopes) == len(set(scopes)),
                   "detail": "%d unique" % len(set(scopes))})
    return {"ok": all(item["ok"] for item in checks), "checks": checks}


def _independent_count(tasks):
    return sum(1 for t in tasks if str(t.get("verifierId") or "") != str(t.get("assigneeId") or ""))


def _mode(mission, tasks, contract):
    parallel = any(int(item.get("size") or 0) >= 2 for item in contract.get("waves") or [])
    checks = [len(tasks) >= 3, parallel, bool(contract.get("interfaces")),
              all(t.get("acceptance") for t in tasks), len(mission.get("members") or []) > 1]
    return ("multi-agent" if all(checks) else "single-agent",
            {"independentUnits": len(tasks) >= 3, "parallel": parallel,
             "contract": bool(contract.get("interfaces")),
             "automatedAcceptance": all(t.get("acceptance") for t in tasks),
             "multipleMembers": len(mission.get("members") or []) > 1})


def public_summary(mission):
    """Serializable workflow view. Never mutates the mission."""
    workflow = (mission or {}).get("workflow") or {}
    if not workflow.get("enabled"):
        return {
            "id": WORKFLOW_ID, "version": WORKFLOW_VERSION, "enabled": False,
            "legacy": True, "status": "legacy",
            "messageZh": "旧任务未启用 v2.0 标准；新建任务会自动启用。",
            "messageEn": "Legacy mission: v2.0 is enabled automatically for new missions.",
        }
    stages = _stage_rows(mission)
    waves = _wave_rows(mission, stages)
    gates = _gates(mission, stages)
    tasks = mission.get("tasks") or []
    contract = workflow.get("contract") or {}
    status = _mission_status(mission, stages)
    current_stage = next((item for item in stages if item.get("status") not in ("done",)), stages[-1])
    current_wave = next((item for item in waves if item.get("status") != "done"), waves[-1] if waves else None)
    mode, mode_checks = _mode(mission, tasks, contract)
    independent = _independent_count(tasks)
    view = {
        "id": workflow.get("id") or WORKFLOW_ID,
        "version": workflow.get("version") or WORKFLOW_VERSION,
        "enabled": True,
        "legacy": False,
        "default": True,
        "nameZh": NAME_ZH,
        "nameEn": NAME_EN,
        "mode": mode,
        "modeChecks": mode_checks,
        "status": status,
        "stages": stages,
        "waves": waves,
        "gates": gates,
        "currentStage": current_stage.get("id") if current_stage else "",
        "currentStageLabelZh": current_stage.get("id", "") + " " + current_stage.get("titleZh", ""),
        "currentStageLabelEn": current_stage.get("id", "") + " " + current_stage.get("titleEn", ""),
        "currentWave": current_wave,
        "limits": workflow.get("limits") or LIMITS,
        "permissions": workflow.get("permissions") or {key: value["zh"] for key, value in PERMISSIONS.items()},
        "independentVerification": {
            "independent": independent,
            "total": len(tasks),
            "count": independent,
            "labelZh": "%d/%d 个任务由非作者验收" % (independent, len(tasks)),
            "labelEn": "%d/%d tasks verified by a non-author" % (independent, len(tasks)),
        },
        "taskCardCoverage": {
            "total": len(tasks),
            "covered": sum(1 for t in tasks if t.get("taskCard")),
        },
        "contract": {
            "id": contract.get("id"),
            "version": contract.get("version"),
            "objective": contract.get("objective"),
            "acceptance": contract.get("acceptance"),
            "nonGoals": contract.get("nonGoals"),
            "interfaces": contract.get("interfaces") or [],
            "dataModel": contract.get("dataModel"),
            "fileOwnership": contract.get("fileOwnership") or [],
            "testEntry": contract.get("testEntry"),
            "dependencyChanges": contract.get("dependencyChanges"),
            "stopConditions": contract.get("stopConditions") or [],
            "cyclicDependencies": contract.get("cyclicDependencies") or [],
            "waveSplit": bool(contract.get("waveSplit")),
            "artifactId": contract.get("artifactId"),
            "artifactName": contract.get("artifactName"),
        },
        "checks": validate(mission),
    }
    return view


def prompt_block(mission, task):
    """Compact standard block injected into every task execution prompt."""
    workflow = (mission or {}).get("workflow") or {}
    if not workflow.get("enabled"):
        return ""
    card = task.get("taskCard") or task_card(mission, task)
    verifier = task.get("verifierName") or "系统独立校验"
    ownership = task.get("ownership") or ownership_for(task)
    contract = workflow.get("contract") or {}
    lines = [
        "执行标准：多 Agent 工作流 v2.0（默认，不可跳过任务卡、契约、波次和独立验收）。",
        "阶段：" + (task.get("stageLabelZh") or "G6 施工") + " · 第 " + str(task.get("wave") or 1) + " 波。",
        "任务卡：",
        "- 目标：" + _clip(card.get("goal"), 360),
        "- 输入：" + "；".join(_list(card.get("inputs"), 6)),
        "- 输出：" + "；".join(_list(card.get("outputs"), 4)),
        "- 成功标准：" + _clip(card.get("successCriteria"), 300),
        "- 非目标：" + _clip(card.get("nonGoals"), 260),
        "- 停止条件：" + "；".join(_list(card.get("stopConditions"), 5)),
        "- 权限：A 自主 / B 需老板确认 / C 禁止。不得外泄密钥、绕过审批或支付。",
        "文件所有权：" + _clip(ownership.get("scope"), 220) + "。共享文件只能由协调/发布任务修改。",
        "契约：v" + str(contract.get("version") or "1.0") + "；测试入口：" + _clip(contract.get("testEntry"), 180),
        "独立验收：Verifier「" + str(verifier) + "」不得是任务作者；汇报必须附证据。",
        "执行要求：先列 3-7 步计划；只改任务卡范围；不新增依赖；契约有歧义立即停止并报告；完成后不自行合并。",
        "硬限制：单任务最多 20 步、30 次工具调用、10 分钟、2 次重试；超出即暂停并汇报。",
    ]
    return "\n".join(lines)


def preview_task(task, mission):
    """Stage/task-card metadata for the pre-create recommendation UI."""
    by_id = {t.get("id"): t for t in mission.get("tasks") or []}
    stages = stages_for_key(task.get("key"))
    label_zh, label_en = stage_label(stages)
    card = task_card(mission, task, by_id)
    return {
        "key": task.get("key"),
        "stage": stages[0],
        "stages": stages,
        "stageLabelZh": label_zh,
        "stageLabelEn": label_en,
        "taskCard": card,
        "ownership": ownership_for(task),
    }


def contract_markdown(mission):
    workflow = mission.get("workflow") or {}
    contract = workflow.get("contract") or {}
    lines = [
        "# 契约：" + str(mission.get("title") or "任务") + " v" + str(contract.get("version") or "1.0"),
        "",
        "> 默认执行标准：" + NAME_ZH + " v" + WORKFLOW_VERSION + "（" + WORKFLOW_ID + "）",
        "> 任务：" + str(mission.get("id") or ""),
        "> 生成：" + str(contract.get("createdAt") or ""),
        "",
        "## 1. 目标与验收",
        "",
        "**目标**：" + str(contract.get("objective") or ""),
        "",
        "**验收**：" + str(contract.get("acceptance") or ""),
        "",
        "**非目标**：" + str(contract.get("nonGoals") or ""),
        "",
        "## 2. 接口",
        "",
    ]
    for row in contract.get("interfaces") or []:
        lines.append("- " + str(row))
    lines += [
        "",
        "## 3. 数据模型",
        "",
        str(contract.get("dataModel") or ""),
        "",
        "## 4. 文件所有权",
        "",
        "| 任务 | 角色 | 执行人 | 波次 | 可写范围 | 独立 Verifier |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for row in contract.get("fileOwnership") or []:
        lines.append("| %s | %s | %s | %s | %s | %s |" % (
            row.get("key") or row.get("taskId"), row.get("role") or "",
            row.get("assigneeName") or row.get("assigneeId") or "",
            row.get("wave") or "", row.get("scope") or "",
            row.get("verifierName") or row.get("verifierId") or "",
        ))
    lines += [
        "",
        "## 5. 命名与测试入口",
        "",
        "- 命名：" + str(contract.get("naming") or ""),
        "- 测试入口：" + str(contract.get("testEntry") or ""),
        "- 依赖变更：" + str(contract.get("dependencyChanges") or ""),
        "",
        "## 6. 波次",
        "",
        "- " + str(contract.get("wavePolicy") or ""),
    ]
    for wave in contract.get("waves") or []:
        lines.append("- 第 %s 波：%s（%s 个任务）" % (
            wave.get("index"), "、".join(wave.get("taskKeys") or []), wave.get("size")))
    lines += [
        "",
        "## 7. 任务卡",
        "",
    ]
    by_id = {t.get("id"): t for t in mission.get("tasks") or []}
    for row in contract.get("fileOwnership") or []:
        task = by_id.get(row.get("taskId")) or {}
        card = task.get("taskCard") or {}
        lines += [
            "### " + str(task.get("title") or row.get("key") or "任务"),
            "",
            "- 阶段：" + str(card.get("stageLabelZh") or task.get("stageLabelZh") or ""),
            "- 目标：" + str(card.get("goal") or ""),
            "- 输入：" + "；".join(card.get("inputs") or []),
            "- 输出：" + "；".join(card.get("outputs") or []),
            "- 成功标准：" + str(card.get("successCriteria") or ""),
            "- 非目标：" + str(card.get("nonGoals") or ""),
            "- 停止条件：" + "；".join(card.get("stopConditions") or []),
            "",
        ]
    lines += [
        "## 8. 停止条件",
        "",
    ]
    for item in contract.get("stopConditions") or []:
        lines.append("- " + str(item))
    lines += [
        "",
        "## 变更记录",
        "",
        "| 版本 | 日期 | 变更 | 批准人 |",
        "| --- | --- | --- | --- |",
    ]
    for row in contract.get("changeLog") or []:
        lines.append("| %s | %s | %s | %s |" % (
            row.get("version"), row.get("date"), row.get("change"), row.get("approvedBy")))
    lines.append("")
    return "\n".join(lines)
