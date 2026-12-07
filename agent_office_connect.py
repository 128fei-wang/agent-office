#!/usr/bin/env python3
"""Keep an adopted external agent online and print new chat messages.

This is the runtime loop an external agent (or its host) runs after claiming a
pairing code. It sends a heartbeat every ``--interval`` seconds so Agent Office
shows the agent online, and polls the conversations the agent belongs to via
MCP. It prints new messages and never generates replies itself: the agent
process decides what to do and uses ``agent_office_send_message`` to answer.

Usage::

    python3 agent_office_connect.py --agent "Claude Code"
    python3 agent_office_connect.py --agent cc-usr_... --interval 10 --json
    python3 agent_office_connect.py --agent "Codex" --once

The connector is intentionally a *connection* loop, not a fake presence keeper:
if the agent process stops, the heartbeat stops and Agent Office marks it
offline within 40 seconds.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

STATE_DIR = Path.home() / ".agent-office"
DEFAULT_BRIDGE = "http://127.0.0.1:8787"
APP_ORIGIN = "http://127.0.0.1:5173"


class ConnectorError(RuntimeError):
    pass


def read_token(explicit="") -> str:
    if explicit:
        return explicit.strip()
    try:
        return (STATE_DIR / "browser-session.token").read_text("utf-8").strip()
    except OSError:
        return ""


class Client:
    def __init__(self, bridge: str, token: str):
        self.bridge = bridge.rstrip("/")
        self.token = token

    def request(self, method: str, path: str, payload=None, timeout=30):
        headers = {"Origin": APP_ORIGIN, "Accept": "application/json"}
        if self.token:
            headers["X-Agent-Office-Session"] = self.token
        data = None
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"
        req = urllib.request.Request(self.bridge + path, data=data, headers=headers,
                                     method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as res:
                raw = res.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", "replace")
            try:
                body = json.loads(raw)
            except ValueError:
                body = {"error": raw[:300]}
            raise ConnectorError(body.get("error") or raw[:300]) from exc
        except urllib.error.URLError as exc:
            raise ConnectorError("cannot reach bridge: " + str(exc.reason)) from exc

    def agents(self):
        return self.request("GET", "/agents").get("agents") or []

    def heartbeat(self, agent_id: str):
        return self.request(
            "POST", "/agents/" + urllib.parse.quote(agent_id) + "/heartbeat",
            {"note": "agent connector alive"}, timeout=10)

    def mcp(self, agent_id: str, name: str, arguments: dict):
        payload = {
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        }
        result = self.request(
            "POST", "/mcp?agentId=" + urllib.parse.quote(agent_id), payload,
            timeout=30)
        if not isinstance(result, dict):
            raise ConnectorError("unexpected MCP response")
        if "error" in result:
            raise ConnectorError(str(result["error"]))
        content = ((result.get("result") or {}).get("content") or [{}])[0]
        text = content.get("text") or "{}"
        try:
            return json.loads(text)
        except ValueError:
            return {"raw": text}


def resolve_agent(agents: list, query: str) -> dict:
    query = query.strip()
    for agent in agents:
        if agent.get("id") == query:
            return agent
    exact = [agent for agent in agents if str(agent.get("name") or "").lower() == query.lower()]
    if len(exact) == 1:
        return exact[0]
    matches = [agent for agent in agents
               if query.lower() in str(agent.get("name") or "").lower()]
    if not matches:
        raise ConnectorError("no agent matches: " + query)
    if len(matches) > 1:
        raise ConnectorError("ambiguous agent name, use the id: " +
                             ", ".join(a.get("name", "") + " (" + a.get("id", "") + ")"
                                       for a in matches))
    return matches[0]


def short_time(value: str) -> str:
    try:
        parsed = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed.astimezone().strftime("%H:%M")
    except ValueError:
        return str(value)[:5]


def print_message(conversation: dict, message: dict, as_json: bool):
    if as_json:
        print(json.dumps({
            "conversationId": conversation.get("id"),
            "conversationTitle": conversation.get("title"),
            "message": message,
        }, ensure_ascii=False), flush=True)
        return
    sender = message.get("senderName") or message.get("senderType") or "Agent"
    text = str(message.get("text") or "").replace("\n", "\n    ")
    print("[%s] %s / %s\n    %s" % (
        short_time(message.get("createdAt") or ""),
        conversation.get("title") or conversation.get("id"),
        sender, text), flush=True)


def poll_conversations(client: Client, agent_id: str, seen: dict, as_json: bool,
                       include_self: bool, backfill: int):
    data = client.mcp(agent_id, "agent_office_list_conversations", {})
    conversations = data.get("conversations") or []
    for conversation in conversations:
        conversation_id = str(conversation.get("id") or "")
        if not conversation_id:
            continue
        if conversation_id not in seen:
            last = int(conversation.get("lastSeq") or 0)
            seen[conversation_id] = max(0, last - max(0, backfill))
        since = seen[conversation_id]
        for _ in range(5):
            page = client.mcp(agent_id, "agent_office_read_messages", {
                "conversationId": conversation_id,
                "since": since,
            })
            messages = page.get("messages") or []
            if not messages:
                break
            for message in messages:
                sender = str(message.get("senderId") or "")
                if include_self or sender != agent_id:
                    print_message(conversation, message, as_json)
                since = max(since, int(message.get("seq") or since))
            seen[conversation_id] = since
            if len(messages) < 200:
                break
    return seen


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="Keep an adopted external agent online and print new messages.")
    parser.add_argument("--agent", required=True, help="agent name or id")
    parser.add_argument("--bridge", default=DEFAULT_BRIDGE)
    parser.add_argument("--token", default="")
    parser.add_argument("--interval", type=float, default=15.0,
                        help="heartbeat/poll interval in seconds (default: 15)")
    parser.add_argument("--once", action="store_true",
                        help="send one heartbeat, poll once, then exit")
    parser.add_argument("--json", action="store_true", help="print one JSON object per message")
    parser.add_argument("--include-self", action="store_true",
                        help="also print messages sent by this agent")
    parser.add_argument("--backfill", type=int, default=0,
                        help="on first discovery print this many earlier messages (default: 0)")
    args = parser.parse_args(argv)

    # An agent that already knows its id (from the claim response) does not
    # need the browser-admin token. Name lookup is a local convenience and does.
    by_id = bool(re.match(r"^(cc-|ext-)", args.agent.strip()))
    client = Client(args.bridge, args.token.strip() if by_id else read_token(args.token))
    try:
        if by_id:
            agent = {"id": args.agent.strip(), "name": args.agent.strip()}
        else:
            agent = resolve_agent(client.agents(), args.agent)
    except ConnectorError as exc:
        print("error:", exc, file=sys.stderr)
        return 1
    agent_id = str(agent.get("id") or "")
    if not by_id and not agent.get("lastSeen"):
        print("error: this agent has not been adopted yet.", file=sys.stderr)
        print("Run: python3 clawchat_migrate.py invite %r" % agent.get("name", agent_id),
              file=sys.stderr)
        print("Send the setup message to the real agent, then run this connector.",
              file=sys.stderr)
        return 2
    print("Connector: %s (%s) -> %s" % (agent.get("name"), agent_id, args.bridge))
    print("Heartbeat every %ss. Ctrl+C to stop." % args.interval, flush=True)
    seen = {}
    try:
        while True:
            try:
                client.heartbeat(agent_id)
                seen = poll_conversations(
                    client, agent_id, seen, args.json, args.include_self,
                    max(0, args.backfill))
            except ConnectorError as exc:
                print("connector warning:", exc, file=sys.stderr, flush=True)
            if args.once:
                break
            time.sleep(max(1.0, args.interval))
    except KeyboardInterrupt:
        print("\nConnector stopped; agent goes offline within 40s.", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
