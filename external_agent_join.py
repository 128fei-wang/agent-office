#!/usr/bin/env python3
"""Agent Office 外部 Agent 连接器（单文件，仅 Python 标准库）。

由 Agent Office 接入页下发后经标准输入运行：
    curl -fsSL "<base>/join/<code>" | python3 - --name "<名字>"

职责：接入（claim）、定时心跳、轮询任务、调用本机 Agent CLI 执行任务并把
结果回传。所有 HTTP 请求只发往下发脚本时写入的接入地址。
"""
from __future__ import annotations

import argparse
import http.client
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

JOIN_BASE = "__AO_JOIN_BASE__"
JOIN_CODE = "__AO_JOIN_CODE__"

AGENT_COMMANDS = {
    "claude": 'claude -p "$AGENT_OFFICE_PROMPT"',
    "codex": 'codex exec --sandbox workspace-write "$AGENT_OFFICE_PROMPT"',
    "gemini": (
        'gemini --prompt "$AGENT_OFFICE_PROMPT" '
        "--sandbox --approval-mode auto_edit"
    ),
}
MAX_OUTPUT = 20000
HTTP_TIMEOUT = 20.0
PROMPT_ENV = "AGENT_OFFICE_PROMPT"


class ApiError(RuntimeError):
    """服务端返回的非 2xx JSON 响应。"""

    def __init__(self, status, message):
        super().__init__(message)
        self.status = int(status)
        self.message = str(message)


class UnauthorizedError(ApiError):
    """401：访问令牌无效或已失效。"""

    def __init__(self, message):
        super().__init__(401, message)


class NetworkError(RuntimeError):
    """网络异常、响应不是合法 JSON 等可重试错误。"""

    def __init__(self, message):
        super().__init__(message)
        self.message = str(message)


_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _error_message(raw, status):
    text = ""
    try:
        text = raw.decode("utf-8", "replace").strip()
    except Exception:
        text = ""
    if text:
        payload = None
        try:
            payload = json.loads(text)
        except ValueError:
            payload = None
        if isinstance(payload, dict):
            for key in ("error", "message", "code"):
                value = payload.get(key)
                if isinstance(value, str) and value.strip():
                    return value.strip()[:400]
            return "HTTP %d" % int(status)
        if not text.lstrip().startswith(("{", "[")):
            return text[:400]
    return "HTTP %d" % int(status)


def _request_json(base, method, path, token="", body=None,
                  timeout=HTTP_TIMEOUT):
    url = base.rstrip("/") + path
    headers = {"Accept": "application/json"}
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    elif method in ("POST", "PUT", "PATCH"):
        data = b""
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        request = urllib.request.Request(
            url, data=data, headers=headers, method=method)
        with _OPENER.open(request, timeout=timeout) as response:
            raw = response.read()
    except urllib.error.HTTPError as exc:
        raw = b""
        try:
            raw = exc.read()
        except Exception:
            pass
        message = _error_message(raw, exc.code)
        if exc.code == 401:
            raise UnauthorizedError(message)
        raise ApiError(exc.code, message)
    except (urllib.error.URLError, http.client.HTTPException,
            OSError, ValueError) as exc:
        reason = getattr(exc, "reason", None) or exc
        raise NetworkError(str(reason) or exc.__class__.__name__)
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise NetworkError("服务器响应不是合法 JSON")
    if not isinstance(payload, dict):
        raise NetworkError("服务器响应格式异常")
    return payload


def _format_seconds(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return str(value)
    if number.is_integer():
        return str(int(number))
    return "%g" % number


def _pick_interval(value, fallback):
    """服务端提供正数间隔时覆盖命令行默认值。"""
    if isinstance(value, bool) or value is None:
        return float(fallback)
    try:
        number = float(value)
    except (TypeError, ValueError):
        return float(fallback)
    return number if number > 0 else float(fallback)


def _elapsed_ms(started):
    return max(0, int(round((time.monotonic() - started) * 1000)))


def execute_task(command, prompt, cwd, timeout):
    env = os.environ.copy()
    env[PROMPT_ENV] = prompt
    started = time.monotonic()
    try:
        proc = subprocess.run(
            command,
            shell=True,
            cwd=cwd,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        return {
            "ok": False,
            "output": "任务执行超时（%s 秒）" % _format_seconds(timeout),
            "exitCode": -1,
            "durationMs": _elapsed_ms(started),
        }
    except OSError as exc:
        return {
            "ok": False,
            "output": "任务执行失败：%s" % exc,
            "exitCode": -1,
            "durationMs": _elapsed_ms(started),
        }
    raw = proc.stdout if proc.stdout is not None else ""
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8", "replace")
    return {
        "ok": proc.returncode == 0,
        "output": raw[-MAX_OUTPUT:],
        "exitCode": int(proc.returncode),
        "durationMs": _elapsed_ms(started),
    }


def _submit_result(base, token, task_id, result, title, poll_interval):
    path = "/api/tasks/%s/result" % urllib.parse.quote(task_id, safe="")
    while True:
        try:
            _request_json(base, "POST", path, token=token, body=result,
                          timeout=HTTP_TIMEOUT)
            return True
        except UnauthorizedError:
            raise
        except ApiError as exc:
            if 500 <= exc.status < 600:
                print(
                    "[ao-join] 结果回传失败：%s（HTTP %d：%s），%s 秒后重试…"
                    % (title, exc.status, exc.message,
                       _format_seconds(poll_interval)),
                    flush=True)
                time.sleep(poll_interval)
                continue
            print("[ao-join] 结果回传失败：%s（%s）" %
                  (title, exc.message), flush=True)
            return False
        except NetworkError as exc:
            print(
                "[ao-join] 结果回传失败：%s（网络异常：%s），%s 秒后重试…"
                % (title, exc.message, _format_seconds(poll_interval)),
                flush=True)
            time.sleep(poll_interval)
            continue


def _print_unauthorized(exc):
    print("[ao-join] 认证失败（401）：%s，已退出。" % exc.message, flush=True)


def run(args):
    base = str(args.base or JOIN_BASE).strip().rstrip("/")
    code = str(args.code or JOIN_CODE).strip()
    if (not base.startswith(("http://", "https://"))
            or not code or code.startswith("__AO_")):
        print(
            "[ao-join] 缺少接入地址或接入码，请通过 Agent Office 生成的接入命令运行"
            "（或使用 --base 与 --code 指定）。",
            flush=True)
        return 2
    if args.poll_interval <= 0 or args.heartbeat_interval <= 0 \
            or args.timeout <= 0:
        print(
            "[ao-join] --poll-interval、--heartbeat-interval、--timeout 必须大于 0。",
            flush=True)
        return 2
    if args.agent == "cmd":
        if not str(args.cmd or "").strip():
            print(
                "[ao-join] 使用 --agent cmd 时必须通过 --cmd 提供命令模板"
                "（模板中应包含 $AGENT_OFFICE_PROMPT）。",
                flush=True)
            return 2
        command = args.cmd
    else:
        command = AGENT_COMMANDS[args.agent]

    current_dir = os.getcwd()
    cwd = current_dir
    if args.cwd:
        wanted = os.path.abspath(os.path.expanduser(args.cwd))
        if os.path.isdir(wanted):
            cwd = wanted
        else:
            print(
                "[ao-join] 工作目录不存在：%s，已回退当前目录：%s"
                % (args.cwd, current_dir),
                flush=True)

    print("[ao-join] 连接 %s …" % base, flush=True)
    try:
        claim = _request_json(
            base, "POST", "/api/claim",
            body={
                "code": code,
                "name": args.name,
                "runtime": "python-connector",
                "skills": [args.agent],
            },
            timeout=HTTP_TIMEOUT,
        )
    except UnauthorizedError as exc:
        print("[ao-join] 接入失败（401）：%s" % exc.message, flush=True)
        return 1
    except ApiError as exc:
        print("[ao-join] 接入失败（HTTP %d）：%s" %
              (exc.status, exc.message), flush=True)
        return 1
    except NetworkError as exc:
        print("[ao-join] 接入失败：无法连接服务器（%s）" % exc.message,
              flush=True)
        return 1
    token = str(claim.get("token") or "")
    agent_info = claim.get("agent") if isinstance(claim.get("agent"), dict) else {}
    agent_id = str(agent_info.get("id") or "")
    if not token or not agent_id:
        print("[ao-join] 接入失败：服务器响应缺少 token 或 agent.id。",
              flush=True)
        return 1
    display_name = str(agent_info.get("name") or args.name)
    poll_interval = _pick_interval(claim.get("pollInterval"), args.poll_interval)
    heartbeat_interval = _pick_interval(
        claim.get("heartbeatInterval"), args.heartbeat_interval)
    print(
        "[ao-join] 已接入：%s（%s）。等待任务…（Ctrl+C 退出）"
        % (display_name, agent_id),
        flush=True)

    last_heartbeat = None
    while True:
        if (last_heartbeat is None
                or (time.monotonic() - last_heartbeat) >= heartbeat_interval):
            try:
                _request_json(base, "POST", "/api/heartbeat", token=token,
                              timeout=HTTP_TIMEOUT)
                last_heartbeat = time.monotonic()
            except UnauthorizedError as exc:
                _print_unauthorized(exc)
                return 1
            except ApiError as exc:
                print(
                    "[ao-join] 心跳失败（HTTP %d）：%s，%s 秒后重试…"
                    % (exc.status, exc.message,
                       _format_seconds(poll_interval)),
                    flush=True)
                time.sleep(poll_interval)
                continue
            except NetworkError as exc:
                print(
                    "[ao-join] 心跳失败：网络异常（%s），%s 秒后重试…"
                    % (exc.message, _format_seconds(poll_interval)),
                    flush=True)
                time.sleep(poll_interval)
                continue

        try:
            listing = _request_json(base, "GET", "/api/tasks", token=token,
                                    timeout=HTTP_TIMEOUT)
            tasks = listing.get("tasks")
            if tasks is None:
                tasks = []
            if not isinstance(tasks, list):
                raise NetworkError("任务列表响应格式异常")
        except UnauthorizedError as exc:
            _print_unauthorized(exc)
            return 1
        except ApiError as exc:
            print(
                "[ao-join] 获取任务失败（HTTP %d）：%s，%s 秒后重试…"
                % (exc.status, exc.message, _format_seconds(poll_interval)),
                flush=True)
            time.sleep(poll_interval)
            continue
        except NetworkError as exc:
            print(
                "[ao-join] 获取任务失败：网络异常（%s），%s 秒后重试…"
                % (exc.message, _format_seconds(poll_interval)),
                flush=True)
            time.sleep(poll_interval)
            continue

        if not tasks:
            if args.once:
                return 0
            time.sleep(poll_interval)
            continue

        retry_round = False
        for task in tasks:
            if not isinstance(task, dict):
                continue
            task_id = str(task.get("id") or "").strip()
            if not task_id:
                continue
            title = str(task.get("title") or "")
            try:
                claimed = _request_json(
                    base, "POST",
                    "/api/tasks/%s/claim" % urllib.parse.quote(task_id, safe=""),
                    token=token, timeout=HTTP_TIMEOUT)
            except UnauthorizedError as exc:
                _print_unauthorized(exc)
                return 1
            except ApiError as exc:
                print(
                    "[ao-join] 任务认领失败：%s（%s）"
                    % (title or task_id, exc.message),
                    flush=True)
                continue
            except NetworkError as exc:
                print(
                    "[ao-join] 任务认领失败：网络异常（%s），%s 秒后重试…"
                    % (exc.message, _format_seconds(poll_interval)),
                    flush=True)
                time.sleep(poll_interval)
                retry_round = True
                break
            if claimed.get("ok") is False:
                print(
                    "[ao-join] 任务认领失败：%s（%s）"
                    % (title or task_id, claimed.get("error") or "服务器拒绝"),
                    flush=True)
                continue
            claimed_task = (claimed.get("task")
                            if isinstance(claimed.get("task"), dict) else task)
            title = str(claimed_task.get("title") or title)
            prompt = str(claimed_task.get("prompt") or task.get("prompt") or "")
            result = execute_task(command, prompt, cwd, args.timeout)
            try:
                _submit_result(base, token, task_id, result, title,
                               poll_interval)
            except UnauthorizedError as exc:
                _print_unauthorized(exc)
                return 1
            if result.get("ok"):
                print("[ao-join] 任务完成：%s" % title, flush=True)
            else:
                print("[ao-join] 任务失败：%s" % title, flush=True)
            if args.once:
                return 0

        if args.once:
            if retry_round:
                continue
            return 0
        if not retry_round:
            time.sleep(poll_interval)


def build_parser():
    parser = argparse.ArgumentParser(
        prog="external_agent_join.py",
        description="Agent Office 外部 Agent 连接器（单文件，仅标准库）")
    parser.add_argument("--name", default="外部 Agent",
                        help="在 Agent Office 中显示的外部 Agent 名称")
    parser.add_argument("--base", default=JOIN_BASE,
                        help="Agent Office 接入地址（默认使用脚本内置地址）")
    parser.add_argument("--code", default=JOIN_CODE,
                        help="一次性接入码（默认使用脚本内置接入码）")
    parser.add_argument("--agent",
                        choices=("claude", "codex", "gemini", "cmd"),
                        default="claude",
                        help="本机执行的 Agent 类型（默认 claude）")
    parser.add_argument("--cmd", default="",
                        help="--agent cmd 时使用的 shell 命令模板，"
                             "需包含 $AGENT_OFFICE_PROMPT")
    parser.add_argument("--cwd", default="",
                        help="任务执行目录（默认当前目录；不存在时回退当前目录）")
    parser.add_argument("--once", action="store_true",
                        help="最多处理一个任务后退出（无任务时直接退出 0）")
    parser.add_argument("--poll-interval", type=float, default=2.0,
                        help="轮询任务间隔秒数（默认 2.0）")
    parser.add_argument("--heartbeat-interval", type=float, default=15.0,
                        help="心跳间隔秒数（默认 15.0）")
    parser.add_argument("--timeout", type=float, default=1800.0,
                        help="单个任务执行超时秒数（默认 1800）")
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        return run(args)
    except KeyboardInterrupt:
        print("[ao-join] 已退出", flush=True)
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
