"""Managed vendor CLIs on the host, separate from sign-in and inference."""
import re
from typing import Any, Literal, cast
from typing_extensions import NotRequired, TypedDict
from ._errors import DriverError
from ._protocol import valid_timestamp

ProviderRuntimeKind = Literal["codex", "claude-code", "antigravity"]
RUNTIME_KINDS: tuple[ProviderRuntimeKind, ...] = ("codex", "claude-code", "antigravity")

class ProviderRuntimeOperation(TypedDict):
    action: Literal["status", "check", "install", "update", "rollback"]
    kind: ProviderRuntimeKind

class ProviderRuntimeConfigure(TypedDict):
    action: Literal["configure"]
    kind: ProviderRuntimeKind
    automaticUpdates: bool

class ProviderRuntimeCancel(TypedDict):
    action: Literal["cancel"]
    kind: ProviderRuntimeKind
    id: str

ProviderRuntimeRequest = ProviderRuntimeOperation | ProviderRuntimeConfigure | ProviderRuntimeCancel

class ProviderRuntimeError(TypedDict):
    code: str
    message: str

class ProviderRuntimeActive(TypedDict):
    version: str
    binary: str

class ProviderRuntimeLatest(TypedDict):
    version: str
    since: str

class ProviderRuntimeAttempt(TypedDict):
    id: str
    phase: Literal["downloading", "verifying", "checking", "installed", "failed", "cancelled"]
    version: NotRequired[str]
    downloadBytes: int
    totalBytes: NotRequired[int]
    canCancel: bool
    updatedAt: str
    error: NotRequired[ProviderRuntimeError]

class ProviderRuntimeInfo(TypedDict):
    kind: ProviderRuntimeKind
    platform: Literal["linux-x64"]
    active: NotRequired[ProviderRuntimeActive]
    previous: NotRequired[str]
    latest: NotRequired[ProviderRuntimeLatest]
    checkedAt: NotRequired[str]
    automaticUpdates: bool
    attempt: NotRequired[ProviderRuntimeAttempt]
    error: NotRequired[ProviderRuntimeError]

class ProviderRuntimeSnapshot(TypedDict):
    version: int
    runtimes: list[ProviderRuntimeInfo]

def _match(pattern: str, value: Any) -> bool:
    return isinstance(value, str) and re.fullmatch(pattern, value, re.ASCII) is not None

def _text(value: Any, maximum: int) -> bool:
    return isinstance(value, str) and 0 < len(value) <= maximum

_uuid = r"[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[1-8][a-fA-F0-9]{3}-[89aAbB][a-fA-F0-9]{3}-[a-fA-F0-9]{12}"
_version = r"\d{1,9}\.\d{1,9}\.\d{1,9}"

def runtime_request(value: ProviderRuntimeRequest) -> ProviderRuntimeRequest:
    if isinstance(value, dict) and value.get("kind") in RUNTIME_KINDS:
        action, keys = value.get("action"), set(value) - {"action", "kind"}
        if action in ("status", "check", "install", "update", "rollback") and not keys: return value
        if action == "configure" and keys == {"automaticUpdates"} and type(value.get("automaticUpdates")) is bool: return value
        if action == "cancel" and keys == {"id"} and _match(_uuid, value.get("id")): return value
    raise DriverError("INVALID_RUNTIME_REQUEST", "Choose a supported runtime operation.")

def _pick(value: Any, checks: dict[str, Any], optional: tuple[str, ...] = ()) -> dict[str, Any]:
    """Keep only the contract's fields; a missing or malformed one raises ValueError."""
    if not isinstance(value, dict): raise ValueError
    result = {}
    for key, check in checks.items():
        if key not in value and key in optional: continue
        item = value.get(key)
        if callable(check):
            if not check(item): raise ValueError
            result[key] = item
        else: result[key] = _pick(item, *check)
    return result

def _version_text(value: Any) -> bool: return _match(_version, value)
def _count(value: Any) -> bool: return type(value) is int and 0 <= value <= 9007199254740991
def _flag(value: Any) -> bool: return type(value) is bool

_running = ("downloading", "verifying", "checking")
_error = ({"code": lambda v: _text(v, 80), "message": lambda v: _text(v, 512)},)
_attempt = ({
    "id": lambda v: _match(_uuid, v), "phase": lambda v: v in (*_running, "installed", "failed", "cancelled"),
    "version": _version_text, "downloadBytes": _count, "totalBytes": lambda v: _count(v) and v > 0,
    "canCancel": _flag, "updatedAt": valid_timestamp, "error": _error,
}, ("version", "totalBytes", "error"))
_info = ({
    "kind": lambda v: v in RUNTIME_KINDS, "platform": lambda v: v == "linux-x64",
    "active": ({"version": _version_text, "binary": lambda v: _text(v, 4096)},), "previous": _version_text,
    "latest": ({"version": _version_text, "since": valid_timestamp},), "checkedAt": valid_timestamp,
    "automaticUpdates": _flag, "attempt": _attempt, "error": _error,
}, ("active", "previous", "latest", "checkedAt", "attempt", "error"))

def runtime_snapshot(value: Any, request: ProviderRuntimeRequest) -> ProviderRuntimeSnapshot:
    try:
        if not isinstance(value, dict) or type(value.get("version")) is not int or value["version"] != 2 or not isinstance(value.get("runtimes"), list) or len(value["runtimes"]) != 1: raise ValueError
        runtime = _pick(value["runtimes"][0], *_info)
        attempt = runtime.get("attempt")
        if (runtime["kind"] != request["kind"]
            or (request["action"] == "configure" and runtime["automaticUpdates"] is not request["automaticUpdates"])
            or (request["action"] == "cancel" and (attempt is None or attempt["id"] != request["id"]))
            or (attempt is not None and (attempt["downloadBytes"] > attempt.get("totalBytes", 0) or (attempt["canCancel"] and attempt["phase"] not in _running) or (attempt["phase"] == "failed") != ("error" in attempt)))): raise ValueError
    except ValueError:
        raise DriverError("INVALID_RESPONSE", "The host returned invalid or mismatched runtime state.") from None
    return cast(ProviderRuntimeSnapshot, {"version": 2, "runtimes": [runtime]})
