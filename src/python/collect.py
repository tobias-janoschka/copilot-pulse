import errno
import hashlib
import json
import ntpath
import os
from pathlib import Path
import posixpath
import re
import stat
import sys
import tempfile
from datetime import datetime, timezone


SRC = Path(__file__).resolve().parents[1]
with (SRC / "collector-config.json").open(encoding="utf-8") as source:
    CONFIG = json.load(source)
GROUPS = {tool: group for group, tools in CONFIG["tools"].items() for tool in tools}
UNREADABLE = {errno.EACCES, errno.EPERM, errno.EBUSY}


def digest(value: str, length: int) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:length]


def count(value) -> bool:
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and 0 <= value <= 9007199254740991
            and value % 1 == 0)


def identifier(value):
    return value if isinstance(value, str) and re.fullmatch(r"\w[\w.:-]{0,95}", value, re.ASCII) else None


def model_name(value) -> str:
    return value if isinstance(value, str) and re.fullmatch(r"[a-z0-9][a-z0-9 ._:/()+-]{0,95}", value, re.I | re.ASCII) else "Unreported"


def timestamp(value):
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    except (ValueError, OverflowError):
        return None


def reject_constant(value):
    raise json.JSONDecodeError("Invalid JSON constant", value, 0)


def workspace_fields(file: Path, stats: dict) -> dict:
    try:
        info = file.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > 256 * 1024:
            stats["metadataSkipped"] += 1
            return {}
        lines = file.read_text(encoding="utf-8", errors="replace").removeprefix("\ufeff").splitlines()
    except OSError as error:
        if error.errno == errno.ENOENT:
            return {}
        if error.errno not in UNREADABLE:
            raise
        stats["metadataSkipped"] += 1
        return {}
    fields = {}
    i = 0
    while i < len(lines):
        match = re.fullmatch(r"(name|title|summary|repository|git_root|cwd):\s*(.*?)\s*", lines[i])
        i += 1
        if not match:
            continue
        value = match[2]
        if re.fullmatch(r"[>|][+-]?", value):
            parts = []
            while i < len(lines) and (not lines[i] or lines[i][0].isspace()):
                parts.append(lines[i].strip())
                i += 1
            value = " ".join(parts)
        elif value.startswith('"'):
            try:
                value = json.loads(value, parse_constant=reject_constant, parse_int=float)
            except json.JSONDecodeError:
                stats["metadataSkipped"] += 1
                continue
        elif value.startswith("'") and value.endswith("'"):
            value = value[1:-1].replace("''", "'")
        elif value.lower() in ("~", "null"):
            continue
        else:
            value = re.sub(r"\s+#.*$", "", value)
        if isinstance(value, str) and value.strip():
            fields[match[1]] = value.strip()
    return fields


def describe_chat(meta: dict, context: dict, first: str) -> dict:
    def clean(value):
        if not isinstance(value, str):
            return ""
        text = re.sub(r"\s+", " ", re.sub(r"[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]", " ", value)).strip()
        # Match the browser's limit of 160 UTF-16 code units.
        return text.encode("utf-16-le", errors="surrogatepass")[:320].decode("utf-16-le", errors="surrogatepass")

    title = (clean(meta.get("name")) or clean(context.get("name")) or clean(meta.get("title"))
             or clean(meta.get("summary")) or f"Chat on {first[:10]} at {first[11:16]} UTC")
    for slug in (meta.get("repository"), context.get("repository")):
        if isinstance(slug, str) and re.fullmatch(r"[\w.-]+/[\w.-]+", slug, re.ASCII):
            return {"title": title, "project": slug, "projectKey": f"repo:{slug.lower()}"}
    for directory in (meta.get("git_root"), context.get("gitRoot"), meta.get("cwd"), context.get("cwd")):
        if not isinstance(directory, str) or not directory.strip():
            continue
        windows = bool(re.match(r"^[a-z]:[\\/]|^\\\\", directory, re.I | re.ASCII))
        paths = ntpath if windows else posixpath
        normalized = paths.normpath(directory).rstrip("\\/")
        if not windows and normalized.startswith("//"):
            normalized = "/" + normalized.lstrip("/")
        label = clean(paths.basename(normalized))
        if not label or re.fullmatch("[A-Za-z]:", label) or label == ".":
            continue
        key = digest(normalized.lower() if windows else normalized, 16)
        return {"title": title, "project": label, "projectKey": f"folder:{key}"}
    return {"title": title, "project": "Unassigned project", "projectKey": "unknown"}


def read_session(file: Path, session: str, stats: dict, context: dict) -> list:
    rows, starts, agents, parents, messages, skill_turns = [], {}, {}, {}, {}, {}
    seen = set()
    with file.open(encoding="utf-8", errors="replace") as source:
        for line in source:
            if not line.strip():
                continue
            try:
                event = json.loads(line, parse_constant=reject_constant, parse_int=float)
            except json.JSONDecodeError:
                stats["invalid"] += 1
                continue
            if not isinstance(event, dict) or not isinstance(event.get("data"), dict):
                continue
            data, kind = event["data"], event.get("type")
            if kind == "session.start" and isinstance(data.get("context"), dict):
                for key in ("repository", "gitRoot", "cwd"):
                    if isinstance(data["context"].get(key), str):
                        context[key] = data["context"][key]
            if kind == "session.title_changed" and isinstance(data.get("title"), str):
                context["name"] = data["title"]
            agent_id = event.get("agentId") or data.get("agentId")
            if kind == "assistant.message":
                if data.get("apiCallId"):
                    messages[data["apiCallId"]] = {"agentId": agent_id, "parent": data.get("parentToolCallId"), "turn": data.get("interactionId")}
                continue
            if kind == "tool.execution_start":
                if data.get("toolCallId"):
                    starts[data["toolCallId"]] = {"tool": identifier(data.get("toolName")), "agentId": agent_id, "parent": data.get("parentToolCallId")}
                continue
            request, skill, agent = kind == "session.usage_record", kind == "skill.invoked", kind == "subagent.started"
            if not (request or skill or agent or kind == "tool.execution_complete"):
                continue
            usage, time = data.get("usage"), timestamp(event.get("timestamp"))
            if time is None or (request and not isinstance(usage, dict)):
                stats["invalid"] += 1
                continue
            usage = usage if isinstance(usage, dict) else {}
            identity = (usage.get("apiCallId") or event.get("id")) if request else event.get("id") if skill else data.get("toolCallId") or event.get("id")
            key = (kind, identity)
            if identity and key in seen:
                continue
            if identity:
                seen.add(key)
            start = starts.get(data.get("toolCallId"), {})
            tool = start.get("tool") or identifier(data.get("toolName"))
            name = identifier(data.get("agentName")) or identifier(data.get("agentType"))
            if agent:
                if agent_id and name:
                    agents[agent_id] = name
                if data.get("toolCallId") and (agent_id or name):
                    parents[data["toolCallId"]] = {"agentId": agent_id, "name": name}
            record = {
                "session": session, "source": "cli", "startedAt": time,
                "feature": "requests" if request else "skills" if skill else "agents" if agent else GROUPS.get((tool or "").removeprefix("functions."), "other"),
                "kind": "request" if request else "skill" if skill else "agent" if agent else "tool",
                "model": model_name(usage.get("model") if request else data.get("model")),
                "tool": tool if not (request or skill or agent) else None,
                "tokens": usage["inputTokens"] + usage["outputTokens"] if request and count(usage.get("inputTokens")) and count(usage.get("outputTokens")) else None,
                "success": data["success"] if not (request or skill or agent) and isinstance(data.get("success"), bool) else None
            }
            if request:
                for field in CONFIG["tokenFields"]:
                    record[field] = usage[field] if count(usage.get(field)) else None
                billing = usage.get("copilotUsage")
                amount = billing.get("totalNanoAiu") if isinstance(billing, dict) else None
                status = usage.get("aiCreditsStatus")
                valid_status = "aiCreditsStatus" not in usage or status in ("complete", "partial", "unavailable")
                available = valid_status and status != "unavailable" and count(amount)
                record["totalNanoAiu"] = amount if available else None
                record["aiCreditsStatus"] = (status or "complete") if available else "unavailable"
                if not valid_status or (amount is not None and not count(amount)) or (status in ("complete", "partial") and not count(amount)):
                    stats["invalidCredits"] += 1
                direct_skill = identifier(usage.get("skillName") or data.get("skillName"))
                if direct_skill:
                    record["skill"] = direct_skill
            if skill:
                record["skill"] = identifier(data.get("name")) or "Unnamed skill"
            rows.append({
                "record": record, "agentId": agent_id or (start.get("agentId") if not agent else None),
                "name": name if agent else None,
                "parent": data.get("parentToolCallId") or (usage.get("parentToolCallId") if request else None) or (start.get("parent") if not agent else None),
                "turn": data.get("interactionId") or (usage.get("interactionId") if request else None),
                "call": usage.get("apiCallId") if request else None
            })
    for item in rows:
        message = messages.get(item["call"], {})
        parent = parents.get(item["parent"] or message.get("parent"), {})
        identity = item["agentId"] or message.get("agentId") or parent.get("agentId")
        item["record"]["agent"] = item["name"] or agents.get(identity) or parent.get("name") or (f"Agent {digest(str(identity), 6)}" if identity else "Main / untagged")
        turn = item["turn"] or message.get("turn")
        item["turnKey"] = (identity or item["parent"] or message.get("parent") or "", turn) if turn else None
        if item["record"]["kind"] == "skill" and item["turnKey"]:
            skills = skill_turns.setdefault(item["turnKey"], [])
            if item["record"]["skill"] not in skills:
                skills.append(item["record"]["skill"])
    for item in rows:
        if item["record"]["kind"] == "request" and item["turnKey"] in skill_turns:
            item["record"]["turnSkills"] = skill_turns[item["turnKey"]]
    return [item["record"] for item in rows]


def collect(root: Path) -> dict:
    stats = dict.fromkeys(("logs", "unreadable", "invalid", "invalidCredits", "metadataSkipped"), 0)
    rows, chats = [], {}
    try:
        entries = sorted(root.iterdir())
    except OSError as error:
        if error.errno not in UNREADABLE | {errno.ENOENT}:
            raise
        if error.errno != errno.ENOENT:
            stats["unreadable"] += 1
        entries = []
    for directory in entries:
        try:
            info = directory.lstat()
            if (not stat.S_ISDIR(info.st_mode) or
                    getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)):
                continue
            file = directory / "events.jsonl"
            if not stat.S_ISREG(file.lstat().st_mode):
                continue
            session, context = digest(directory.name, 12), {}
            session_rows = read_session(file, session, stats, context)
            if session_rows:
                meta = workspace_fields(directory / "workspace.yaml", stats)
                chats[session] = describe_chat(meta, context, min(row["startedAt"] for row in session_rows))
                rows.extend(session_rows)
            stats["logs"] += 1
        except OSError as error:
            if error.errno == errno.ENOENT:
                continue
            if error.errno not in UNREADABLE:
                raise
            stats["unreadable"] += 1
    if not rows:
        raise ValueError(f"No supported usage events found ({stats['logs']} CLI logs, {stats['invalid']} invalid records, {stats['unreadable']} unreadable). Run a Copilot CLI chat under this profile and refresh.")
    return {"generatedAt": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"), "rows": rows, "chats": chats, "stats": stats}


def build(root: Path) -> dict:
    snapshot = collect(root)
    template = (SRC / "index.html").read_text(encoding="utf-8")
    marker = CONFIG["templateMarker"]
    if marker not in template:
        raise ValueError("Missing dashboard template marker.")
    payload = json.dumps(snapshot, ensure_ascii=True, separators=(",", ":"), allow_nan=False).replace("<", "\\u003c")
    html = template.replace(marker, f'<script id="snapshot" type="application/json">{payload}</script>', 1)
    descriptor, name = tempfile.mkstemp(prefix="my-usage.", suffix=".tmp", dir=SRC)
    temporary = Path(name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="") as output:
            output.write(html)
        os.replace(temporary, SRC / "my-usage.html")
    finally:
        temporary.unlink(missing_ok=True)
    return snapshot


def main() -> int:
    if any(arg != "--no-open" for arg in sys.argv[1:]):
        print("Usage: python src/python/collect.py [--no-open]. Only Copilot CLI history is collected.", file=sys.stderr)
        return 1
    root = Path(os.environ.get("COPILOT_HOME") or Path.home() / ".copilot") / "session-state"
    try:
        snapshot = build(root)
    except (OSError, ValueError) as error:
        print(f"Cannot generate report: {error}\nNo report was refreshed.", file=sys.stderr)
        return 1
    print(f"Updated src/my-usage.html: {len(snapshot['rows'])} events from {snapshot['stats']['logs']} Copilot CLI logs.")
    stats = snapshot["stats"]
    if stats["invalid"] or stats["unreadable"]:
        print(f"Partial coverage: skipped {stats['invalid']} invalid records and {stats['unreadable']} unreadable logs.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
