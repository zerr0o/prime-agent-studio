"""Prime Agent Studio, from the Python of every agent.

Studio starts the engine with PRIME_STUDIO_TOOLS=<port>:<token>, a loopback port of the
application (lib/studio-tools.mjs). Studio checks that the calling session belongs to a
conversation in progress. The engine loads this module in every session, sub-agents included,
because Studio adds it to the skills that come with the engine (lib/rust-package.mjs).
"""

import asyncio
import base64
import json
import os
import tempfile
from pathlib import Path

import rlm as _rlm

# For the engine only: another Prime Agent started from here has its own package folder.
os.environ.pop("PI_PACKAGE_DIR", None)

__all__ = [
    "browser_click",
    "browser_navigate",
    "browser_open",
    "browser_press",
    "browser_screenshot",
    "browser_snapshot",
    "browser_tab_close",
    "browser_tab_new",
    "browser_tab_select",
    "browser_tabs",
    "browser_type",
    "browser_upload",
    "computer_act",
    "computer_observe",
    "computer_release",
    "computer_status",
    "computer_windows",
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
    for image in reply.get("images", []):
        # Clicks use the pixels of a desktop screenshot: it must reach the model as it is.
        await (_attach if name.startswith("computer_") else _show)(image)
    return reply["result"]


async def _show(image):
    """Give an image to the model, reduced as the engine does for any image."""
    import attach_image

    with tempfile.TemporaryDirectory(prefix="prime-studio-") as folder:
        path = Path(folder, "image.png")
        path.write_bytes(base64.b64decode(image["data"]))
        await attach_image.run(str(path))


async def _attach(image):
    """Give an image to the model at its exact size, with what attach_image itself sends."""
    data = {"mime_type": image["mimeType"], "data": image["data"], "path": "screenshot"}
    _rlm.emit({"application/vnd.prime-agent.attachment+json": data, "text/plain": "Screenshot"})


def _function(name):
    async def call(**arguments):
        try:
            return await _call(name, arguments)
        except StudioError as error:
            raise error.with_traceback(None) from None  # The agent has no use for the frames below.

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

_engine_spawn = _rlm._spawn


async def _spawn(prompt, **arguments):
    """rlm.spawn, with the model and the thinking level that the user chose for this level."""
    given = {name: value for name, value in arguments.items() if value is not None}
    if "kind" in given:  # The engine has its own rules for these agents.
        return await _engine_spawn(prompt, **given)
    named = {name: given[name] for name in ("name", "model", "thinking") if name in given}
    handle = await _engine_spawn(prompt, **{**given, **await _call("subagent", named)})
    try:
        started = {"session_dir": str(handle.session_dir), "model": handle.model}
        await _call("subagent", {**named, "started": started})
    except Exception:
        pass  # Only a trace for the Agents tab: the agent is at work.
    return handle


# rlm.spawn, rlm.spawn_many and the factory all go through this one.
_rlm._spawn = _spawn
