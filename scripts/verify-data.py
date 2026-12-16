#!/usr/bin/env python3
"""CLI entrypoint for read-only Agent Office data/source verification."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import health_check  # noqa: E402


def _build_parser():
    default_home = str(Path.home())
    default_state = str(Path.home() / ".agent-office")
    parser = argparse.ArgumentParser(
        prog="verify-data.py",
        description=(
            "只读验证 Agent Office 的 state 数据完整性、providers 配置、"
            "本机 Agent 与工作区 Git 数据源。"
        ),
        epilog=(
            "退出码：0=通过（非 strict 模式下仅有 warn 也返回 0）；"
            "1=有 warn 且启用 --strict；2=有 error 或用法错误。"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--state-dir",
        default=default_state,
        help="待验证的 state 目录（默认：~/.agent-office；工具只读，不写入）",
    )
    parser.add_argument(
        "--home",
        default=default_home,
        help="主目录（默认：~）；用于回退定位 ~/.agent-office/providers.json",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="json_output",
        help="向 stdout 输出纯 JSON（日志/错误仅走 stderr）",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="将仅有告警的结果视为失败（退出码 1）",
    )
    parser.add_argument(
        "--check-network",
        action="store_true",
        help=(
            "显式开启 provider 端点可达性探测；仅做 <=3s TCP 连接，"
            "不发送密钥或 HTTP 请求（默认关闭）"
        ),
    )
    parser.add_argument(
        "--skip-git",
        action="store_true",
        help="跳过工作区 Git 远程/分支/worktree 探测（路径存在性仍会检查）",
    )
    parser.add_argument(
        "--bridge-url",
        default="",
        help=(
            "可选 bridge 基地址，例如 http://127.0.0.1:8787；"
            "执行 GET /health，若环境存在 AGENT_OFFICE_SESSION_TOKEN 则用于会话头"
        ),
    )
    return parser


def _emit(report, as_json):
    if as_json:
        print(json.dumps(
            report, ensure_ascii=False, sort_keys=False, indent=2))
    else:
        sys.stdout.write(health_check.render_human(report))
        sys.stdout.flush()


def main(argv=None):
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        report = health_check.collect_report_with_options(
            args.state_dir,
            home=args.home,
            check_network=args.check_network,
            skip_git=args.skip_git,
            bridge_url=args.bridge_url or None,
        )
        _emit(report, args.json_output)
        return health_check.exit_code_for_report(
            report, strict=args.strict)
    except Exception as exc:
        safe = health_check.make_error_report(
            "验证执行失败：%s" % type(exc).__name__)
        _emit(safe, args.json_output)
        if not args.json_output:
            print(
                "验证执行失败：%s" % type(exc).__name__,
                file=sys.stderr,
            )
        else:
            print(
                "验证执行失败：%s" % type(exc).__name__,
                file=sys.stderr,
            )
        return 2


if __name__ == "__main__":
    sys.exit(main())
