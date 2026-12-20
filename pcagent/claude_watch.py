"""Claude Code sessions -> agent statuses, read from the transcripts Claude Code writes anyway.

Every Claude Code session (terminal, desktop app, IDE) appends its conversation to
    ~/.claude/projects/<project>/<session id>.jsonl
so nothing has to be installed or configured: this module only reads the new lines of
recently changed files (a few kB per second at most) and keeps one status per session.

    thinking  the user sent a prompt / Claude is working (tool calls, results, thinking)
    waiting   Claude asked the user something and waits (AskUserQuestion, plan approval)
    done      the turn ended (final answer, stop_reason "end_turn")
    idle      interrupted by the user, or nothing happened for a long time

Not visible in transcripts: tool permission prompts (they show up as "thinking").

Run this file directly to print the live statuses:  python pcagent/claude_watch.py
"""
import json
import os
import re
import time
from pathlib import Path

ROOT = Path(os.environ.get("CLAUDE_CONFIG_DIR", Path.home() / ".claude")) / "projects"
LIST_FOR = 60 * 60       # s: a session is listed while its transcript changed within this time
STALE_AFTER = 20 * 60    # s: "thinking" / "waiting" without any new line for this long -> idle (closed, crashed)
FIRST_READ = 2_000_000   # bytes read from the end of a transcript seen for the first time
ASK_TOOLS = {"AskUserQuestion", "ExitPlanMode"}


class _Session:
    def __init__(self, path: Path):
        self.path = path
        self.id = path.stem
        self.offset = None
        self.rest = b""
        self.status = "idle"
        self.cwd = ""
        self.title = ""
        self.mtime = 0.0
        self.waiting_for = set()   # tool_use ids of questions not answered yet

    def name(self):
        # the project folder: records carry the shell's current folder, which wanders into subfolders; the
        # transcript's folder name is the project path with every non-alphanumeric character turned into "-"
        if self.cwd:
            want = self.path.parent.name
            for p in [Path(self.cwd), *Path(self.cwd).parents]:
                if re.sub(r"[^A-Za-z0-9]", "-", str(p)) == want:
                    return p.name or str(p)
            return Path(self.cwd).name
        return self.title or "Claude"

    def feed(self, rec: dict):
        if rec.get("isSidechain"):  # subagents work inside the main turn
            return
        t = rec.get("type")
        if rec.get("cwd"):
            self.cwd = rec["cwd"]
        if t == "custom-title":
            self.title = rec.get("customTitle") or self.title
        elif t == "queue-operation" and rec.get("operation") == "dequeue":
            self.status = "thinking"
        elif t == "user":
            self._user(rec)
        elif t == "assistant":
            self._assistant(rec)

    def _user(self, rec):
        content = (rec.get("message") or {}).get("content")
        blocks = content if isinstance(content, list) else [{"type": "text", "text": content or ""}]
        for b in blocks:
            if b.get("type") == "tool_result":
                self.waiting_for.discard(b.get("tool_use_id"))
            elif b.get("type") == "text" and str(b.get("text", "")).startswith("[Request interrupted"):
                self.status, self.waiting_for = "idle", set()
                return
        if rec.get("isMeta"):
            return
        self.status = "waiting" if self.waiting_for else "thinking"

    def _assistant(self, rec):
        msg = rec.get("message") or {}
        for b in msg.get("content") or []:
            if b.get("type") == "tool_use" and b.get("name") in ASK_TOOLS:
                self.waiting_for.add(b.get("id"))
        if self.waiting_for:
            self.status = "waiting"
        elif msg.get("stop_reason") == "end_turn":
            self.status = "done"
        else:
            self.status = "thinking"


class ClaudeWatcher:
    def __init__(self, root: Path = ROOT):
        self.root = root
        self.sessions = {}

    def poll(self):
        """Read what changed; -> [{id, name, status, kind}] for the recently active sessions."""
        now = time.time()
        try:
            files = list(self.root.glob("*/*.jsonl"))
        except OSError:
            files = []
        live = set()
        for f in files:
            try:
                st = f.stat()
            except OSError:
                continue
            if now - st.st_mtime > LIST_FOR:
                continue
            live.add(f)
            s = self.sessions.get(f) or self.sessions.setdefault(f, _Session(f))
            s.mtime = st.st_mtime
            if s.offset is None or st.st_size != s.offset:
                self._read(s, st.st_size)
        for f in [f for f in self.sessions if f not in live]:
            del self.sessions[f]
        out = []
        for s in sorted(self.sessions.values(), key=lambda s: -s.mtime):
            status = s.status
            if status in ("thinking", "waiting") and now - s.mtime > STALE_AFTER:
                status = "idle"
            out.append({"id": s.id, "name": s.name(), "status": status, "kind": "claude", "title": s.title})
        return out

    def _read(self, s: _Session, size: int):
        start = s.offset
        if start is None or size < start:           # first look (or the file was rewritten): only its end
            start = max(0, size - FIRST_READ)
            s.rest = b""
            skip_first = start > 0                  # we probably landed in the middle of a line
        else:
            skip_first = False
        try:
            with open(s.path, "rb") as fh:
                fh.seek(start)
                data = s.rest + fh.read(size - start)
        except OSError:
            return
        s.offset = size
        lines = data.split(b"\n")
        s.rest = lines.pop()                         # an unfinished last line waits for the next poll
        if skip_first and lines:
            lines.pop(0)
        for line in lines:
            if not line.strip():
                continue
            try:
                s.feed(json.loads(line))
            except (ValueError, AttributeError):
                continue


if __name__ == "__main__":
    w = ClaudeWatcher()
    last = None
    while True:
        now = w.poll()
        view = [(a["name"], a["status"]) for a in now]
        if view != last:
            print(time.strftime("%H:%M:%S"), view, flush=True)
            last = view
        time.sleep(0.5)
