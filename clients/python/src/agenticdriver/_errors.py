from typing import Any, Literal


class DriverError(Exception):
    """resets_at and alternatives come only with RATE_LIMITED. Ask the user before switching."""
    def __init__(self, code: str, message: str, retryable: bool = False, outcome: Literal["uncertain"] | None = None,
                 resets_at: str | None = None, alternatives: list[str] | None = None):
        super().__init__(message)
        self.code, self.retryable = code, retryable
        self.outcome = outcome
        self.resets_at, self.alternatives = resets_at, alternatives

    @classmethod
    def from_info(cls, info: Any) -> "DriverError":
        return cls(info["code"], info["message"], info["retryable"], info.get("outcome"),
                   info.get("resetsAt"), info.get("alternatives"))
