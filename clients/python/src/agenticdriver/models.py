"""Typed wire models. Optional measurements remain absent when unreported."""

from typing import Any, Literal, TypedDict, Union

from .context import (
    ArtifactRequest,
    ContextInput,
    ContextManifest,
    DraftArtifact,
    OmittedArtifacts,
    RemovedFiles,
    MediaType,
)
from .retrieval import RetrievalRequest, RetrievalSearch, RetrievalResult

Json = Union[None, bool, int, float, str, list["Json"], dict[str, "Json"]]
AuthMode = Literal["api-key", "cli-session", "none"]


class HistoryMessage(TypedDict):
    role: Literal["user", "assistant"]
    content: str


SessionMode = Literal["history", "native"]


class SessionIdentity(TypedDict):
    id: str


class SessionHandle(SessionIdentity):
    revision: int


class _SessionCreate(TypedDict):
    provider: str
    model: str
    mode: SessionMode


class SessionCreate(_SessionCreate, total=False):
    history: list[HistoryMessage]
    instructions: str


class _SessionInfo(SessionHandle):
    provider: str
    model: str
    mode: SessionMode
    state: Literal["ready", "running", "interrupted"]
    createdAt: str
    updatedAt: str


class SessionInfo(_SessionInfo, total=False):
    expiresAt: str


class _SessionSnapshot(TypedDict):
    session: SessionInfo
    history: list[HistoryMessage]


class SessionSnapshot(_SessionSnapshot, total=False):
    instructions: str


class SessionDeleteResult(SessionIdentity):
    deleted: Literal[True]


class _Retry(TypedDict):
    maxAttempts: int


class RetryPolicy(_Retry, total=False):
    baseDelayMs: int
    maxDelayMs: int


class _RunRequest(TypedDict):
    provider: str
    model: str
    input: str


class RunRequest(_RunRequest, total=False):
    session: SessionHandle
    instructions: str
    history: list[HistoryMessage]
    attachments: list[ContextInput]
    retrieval: Union[RetrievalRequest, RetrievalSearch]
    outputArtifact: ArtifactRequest
    idempotencyKey: str
    retry: RetryPolicy
    applicationTools: list["ApplicationToolDefinition"]
    approvals: "ApprovalPolicy"
    # "sandboxed" lets the agent use its own tools in an OS sandbox on the host. "device" gives
    # it full access to that computer, where the host owner has granted this to the token.
    mode: Literal["restricted", "sandboxed", "device"]
    # A host-configured folder id, never a path. Optional for sandboxed, required for device.
    workspace: str
    # Work on a private copy of workspace, which itself is never changed. Only for sandboxed
    # runs; the changes come back in the result.
    workspaceCopy: bool
    # A setup profile the host configured and granted. Only for sandboxed runs.
    profile: str
    tools: list[str]
    requiredCapabilities: list[str]
    maxSteps: int
    maxOutputTokens: int
    idleTimeoutMs: int
    outputSchema: dict[str, Any]
    metadata: dict[str, str]


class Usage(TypedDict, total=False):
    inputTokens: int
    outputTokens: int
    cachedInputTokens: int
    reasoningTokens: int
    costUsd: float
    apiEquivalentCostUsd: float


class _Result(TypedDict):
    runId: str
    provider: str
    model: str
    text: str
    usage: Usage
    steps: int
    finishReason: Literal["stop", "length"]


class UsedSetupProfile(TypedDict):
    id: str
    name: str
    version: str
    skills: list[str]
    # The rules file that was loaded; None when the profile has none for this agent.
    rules: Union[str, None]


class RunResult(_Result, total=False):
    session: SessionInfo
    output: Json
    sources: list[ContextManifest]
    artifacts: list[DraftArtifact]
    omittedArtifacts: OmittedArtifacts
    # Files of the folder that a sandboxed run deleted. names may be shorter than count.
    removedFiles: RemovedFiles
    profile: UsedSetupProfile
    retrieval: RetrievalResult


class _Error(TypedDict):
    code: str
    message: str
    retryable: bool


class ErrorInfo(_Error, total=False):
    outcome: Literal["uncertain"]
    resetsAt: str
    alternatives: list[str]


class ProviderHealth(TypedDict):
    status: Literal["ready", "unauthenticated", "unavailable", "unsupported", "unknown"]
    code: str
    message: str
    checkedAt: str


class ProviderRuntime(TypedDict):
    name: str
    version: str


class _ProviderAccount(TypedDict):
    status: Literal["signed-in", "signed-out", "unknown"]


class ProviderAccount(_ProviderAccount, total=False):
    method: str
    email: str
    name: str
    subscription: str


class _ProviderConnectionDetails(TypedDict):
    source: Literal["native-runtime", "provider-api"]
    checkedAt: str


class ProviderConnectionDetails(_ProviderConnectionDetails, total=False):
    runtime: ProviderRuntime
    account: ProviderAccount


class ModelCatalog(TypedDict):
    source: Literal["provider", "configured", "unavailable"]
    models: list[str]
    complete: bool


class _Provider(TypedDict):
    id: str
    name: str
    vendor: str
    authMode: AuthMode
    capabilities: dict[str, bool]


class ProviderInfo(_Provider, total=False):
    models: list[str]
    inputMediaTypes: dict[str, list[MediaType]]
    usageStatId: str
    connection: ProviderConnectionDetails
    health: ProviderHealth
    modelCatalog: ModelCatalog


class ProtocolInfo(TypedDict):
    protocol: Literal["agenticdriver"]
    version: str
    supportedVersions: list[str]
    features: list[str]


class ToolCall(TypedDict):
    id: str
    name: str
    arguments: dict[str, Json]


class _ApplicationToolDefinition(TypedDict):
    name: str
    description: str
    inputSchema: dict[str, Any]


class ApplicationToolDefinition(_ApplicationToolDefinition, total=False):
    outputSchema: dict[str, Any]
    requiresApproval: bool


class ToolExecutionIdentity(TypedDict):
    executionId: str
    runId: str
    callId: str


class ToolExecutionRequest(TypedDict):
    executionId: str
    runId: str
    call: ToolCall


class ToolExecutionSuccess(ToolExecutionIdentity):
    output: Json


class ToolExecutionFailure(ToolExecutionIdentity):
    error: Literal["APPLICATION_TOOL_FAILED"]


ToolExecutionResult = Union[ToolExecutionSuccess, ToolExecutionFailure]


class ToolExecutionReceipt(ToolExecutionIdentity):
    status: Literal["progress", "accepted"]


class _ApprovalPolicy(TypedDict):
    mode: Literal["interactive"]
    idlePolicy: Literal["pause", "continue"]


class ApprovalPolicy(_ApprovalPolicy, total=False):
    expiresAfterMs: int


class _ApprovalRequest(TypedDict):
    approvalId: str
    runId: str
    call: ToolCall
    requestedAt: str
    idlePolicy: Literal["pause", "continue"]


class ApprovalRequest(_ApprovalRequest, total=False):
    expiresAt: str


class ApprovalDecision(TypedDict):
    approvalId: str
    runId: str
    call: ToolCall
    decision: Literal["approve", "deny", "cancel"]


class ApprovalResolution(TypedDict):
    approvalId: str
    runId: str
    callId: str
    outcome: Literal["approved", "denied", "cancelled", "expired"]
    decidedAt: str


class _EventOptional(TypedDict, total=False):
    optional: bool


class _Event(_EventOptional):
    runId: str
    sequence: int
    timestamp: str


class RunStarted(_Event):
    type: Literal["run.started"]
    provider: str
    model: str


class StepStarted(_Event):
    type: Literal["step.started"]
    step: int


class TextDelta(_Event):
    type: Literal["text.delta"]
    text: str


class RunProgress(_Event):
    type: Literal["run.progress"]
    phase: Literal["model", "tool", "context"]


class ToolExecutionRequested(_Event):
    type: Literal["tool.execution.requested"]
    execution: ToolExecutionRequest


class ApprovalRequested(_Event):
    type: Literal["approval.requested"]
    approval: ApprovalRequest


class ApprovalResolved(_Event):
    type: Literal["approval.resolved"]
    resolution: ApprovalResolution


class ToolCalled(_Event):
    type: Literal["tool.called"]
    call: ToolCall


class ToolCompleted(_Event):
    type: Literal["tool.completed"]
    callId: str
    output: Json


class UsageReported(_Event):
    type: Literal["usage.reported"]
    step: int
    usage: Usage


class RunCompleted(_Event):
    type: Literal["run.completed"]
    result: RunResult


class RunFailed(_Event):
    type: Literal["run.failed"]
    error: ErrorInfo


class RunCancelled(_Event):
    type: Literal["run.cancelled"]
    error: ErrorInfo


RunEvent = Union[
    RunStarted,
    StepStarted,
    TextDelta,
    RunProgress,
    ToolExecutionRequested,
    ApprovalRequested,
    ApprovalResolved,
    ToolCalled,
    ToolCompleted,
    UsageReported,
    RunCompleted,
    RunFailed,
    RunCancelled,
]

__all__ = [
    "Json",
    "AuthMode",
    "HistoryMessage",
    "RetryPolicy",
    "RunRequest",
    "Usage",
    "RunResult",
    "ErrorInfo",
    "ProviderHealth",
    "ProviderConnectionDetails",
    "ProviderRuntime",
    "ProviderAccount",
    "ModelCatalog",
    "ProviderInfo",
    "ProtocolInfo",
    "ToolCall",
    "ApplicationToolDefinition",
    "ToolExecutionIdentity",
    "ToolExecutionRequest",
    "ToolExecutionSuccess",
    "ToolExecutionFailure",
    "ToolExecutionResult",
    "ToolExecutionReceipt",
    "ToolExecutionRequested",
    "ApprovalPolicy",
    "ApprovalRequest",
    "ApprovalDecision",
    "ApprovalResolution",
    "ApprovalRequested",
    "ApprovalResolved",
    "RunEvent",
    "RunStarted",
    "StepStarted",
    "TextDelta",
    "RunProgress",
    "ToolCalled",
    "ToolCompleted",
    "UsageReported",
    "RunCompleted",
    "RunFailed",
    "RunCancelled",
]

__all__ += ['SessionMode', 'SessionIdentity', 'SessionHandle', 'SessionCreate', 'SessionInfo', 'SessionSnapshot', 'SessionDeleteResult']
