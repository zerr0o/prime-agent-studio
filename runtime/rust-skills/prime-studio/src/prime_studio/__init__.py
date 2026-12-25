"""Prime Agent Studio, from the agent's Python.

Studio starts the engine with PRIME_STUDIO_TOOLS=<port>:<token>, a loopback port of the
application (lib/studio-tools.mjs). Studio checks that the calling session belongs to a
conversation in progress.
"""

import asyncio
import json
import os
from pathlib import Path

import rlm as _rlm

__all__ = [
    "help",
    "question",
    "roadmap_backlog",
    "roadmap_check",
    "roadmap_milestone",
    "roadmap_plan",
    "roadmap_read",
    "roadmap_work",
    "studio_knowledge_read",
    "studio_knowledge_search",
]


class StudioError(RuntimeError):
    """Studio refused the request, or is not there."""


async def _call(name, arguments):
    port, _, token = os.environ.get("PRIME_STUDIO_TOOLS", "").partition(":")
    if not token:
        raise StudioError("This session was not started by Prime Agent Studio.")
    session = os.environ.get("RLM_SESSION_ID")
    body = json.dumps({"session": session, "tool": name, "arguments": arguments}).encode()
    head = (
        f"POST / HTTP/1.0\r\nAuthorization: Bearer {token}\r\n"
        f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n"
    )
    try:
        reader, writer = await asyncio.open_connection("127.0.0.1", int(port))
        try:
            writer.write(head.encode() + body)
            await writer.drain()
            answer = await reader.read()
        finally:
            writer.close()
    except OSError as error:
        raise StudioError("Prime Agent Studio does not answer.") from error
    reply = json.loads(answer.partition(b"\r\n\r\n")[2] or b'{"error": "Prime Agent Studio does not answer."}')
    if "error" in reply:
        raise StudioError(reply["error"])
    return reply["result"]


def _function(name):
    async def call(**arguments):
        return await _call(name, arguments)

    call.__name__ = call.__qualname__ = name
    return call


for _name in __all__:
    globals()[_name] = _function(_name)


async def question(**arguments):
    result = await _call("question", arguments)
    try:
        # The answer is the next message: nothing is left to say in this turn.
        await _rlm.end_turn()
    except Exception:
        pass  # A cell in the background has no turn to end.
    return result


async def _create_session(prompt, name=None, model=None, thinking=None, cwd=None):
    """Open a new conversation of the project in Studio, where the user follows it live."""
    arguments = {"prompt": prompt, "name": name, "model": model, "thinking": thinking, "cwd": cwd and str(cwd)}
    opened = await _call("new_conversation", arguments)
    return _rlm.RLMCreateSessionHandle(**{**opened, "session_file": Path(opened["session_file"])})


# The engine would open a session that Studio knows nothing about, whatever the user chose.
_rlm.create_session = _create_session
