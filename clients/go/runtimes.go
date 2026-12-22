package agenticdriver

import (
	"context"
	"regexp"
	"time"
)

// Runtime versions, sources and paths are selected by the host, never this request.
// Actions: status, check, install, update, rollback, configure (AutomaticUpdates) and
// cancel (ID). Kinds: codex, claude-code and antigravity.
type ProviderRuntimeRequest struct {
	Action           string `json:"action"`
	Kind             string `json:"kind"`
	ID               string `json:"id,omitempty"`
	AutomaticUpdates *bool  `json:"automaticUpdates,omitempty"`
}
type ProviderRuntimeError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// ProviderRuntimeActive is the version in use. Binary is a path on the execution host.
type ProviderRuntimeActive struct {
	Version string `json:"version"`
	Binary  string `json:"binary"`
}

// ProviderRuntimeLatest is the vendor's latest release and when the host first saw it.
type ProviderRuntimeLatest struct {
	Version string `json:"version"`
	Since   string `json:"since"`
}

// ProviderRuntimeAttempt is the last installation, update or rollback.
type ProviderRuntimeAttempt struct {
	ID            string                `json:"id"`
	Phase         string                `json:"phase"`
	Version       string                `json:"version,omitempty"`
	DownloadBytes *int64                `json:"downloadBytes"`
	TotalBytes    *int64                `json:"totalBytes,omitempty"`
	CanCancel     *bool                 `json:"canCancel"`
	UpdatedAt     string                `json:"updatedAt"`
	Error         *ProviderRuntimeError `json:"error,omitempty"`
}
type ProviderRuntimeInfo struct {
	Kind             string                  `json:"kind"`
	Platform         string                  `json:"platform"`
	Active           *ProviderRuntimeActive  `json:"active,omitempty"`
	Previous         string                  `json:"previous,omitempty"`
	Latest           *ProviderRuntimeLatest  `json:"latest,omitempty"`
	CheckedAt        string                  `json:"checkedAt,omitempty"`
	AutomaticUpdates *bool                   `json:"automaticUpdates"`
	Attempt          *ProviderRuntimeAttempt `json:"attempt,omitempty"`
	Error            *ProviderRuntimeError   `json:"error,omitempty"`
}
type ProviderRuntimeSnapshot struct {
	Version  int                   `json:"version"`
	Runtimes []ProviderRuntimeInfo `json:"runtimes"`
}

// ProviderRuntimeKinds lists the vendor CLIs a host can manage.
var ProviderRuntimeKinds = []string{"codex", "claude-code", "antigravity"}

var runtimeVersion = regexp.MustCompile(`^\d{1,9}\.\d{1,9}\.\d{1,9}$`)

func validRuntimeRequest(r ProviderRuntimeRequest) bool {
	switch r.Kind {
	case "codex", "claude-code", "antigravity":
	default:
		return false
	}
	switch r.Action {
	case "status", "check", "install", "update", "rollback":
		return r.ID == "" && r.AutomaticUpdates == nil
	case "configure":
		return r.ID == "" && r.AutomaticUpdates != nil
	case "cancel":
		return setupUUID.MatchString(r.ID) && r.AutomaticUpdates == nil
	}
	return false
}
func validRuntimeTime(s string) bool {
	_, err := time.Parse(time.RFC3339Nano, s)
	return err == nil
}
func validRuntimeError(e *ProviderRuntimeError) bool {
	return e == nil || e.Code != "" && len(e.Code) <= 80 && e.Message != "" && len(e.Message) <= 512
}
func validRuntimeAttempt(a *ProviderRuntimeAttempt) bool {
	running := false
	switch a.Phase {
	case "downloading", "verifying", "checking":
		running = true
	case "installed", "failed", "cancelled":
	default:
		return false
	}
	if a.DownloadBytes == nil || *a.DownloadBytes < 0 || a.CanCancel == nil || *a.CanCancel && !running {
		return false
	}
	if a.TotalBytes == nil && *a.DownloadBytes != 0 || a.TotalBytes != nil && (*a.TotalBytes <= 0 || *a.TotalBytes > 9007199254740991 || *a.DownloadBytes > *a.TotalBytes) {
		return false
	}
	return setupUUID.MatchString(a.ID) && (a.Version == "" || runtimeVersion.MatchString(a.Version)) &&
		validRuntimeTime(a.UpdatedAt) && validRuntimeError(a.Error) && (a.Phase == "failed") == (a.Error != nil)
}
func validRuntimeSnapshot(s ProviderRuntimeSnapshot, request ProviderRuntimeRequest) bool {
	if s.Version != 2 || len(s.Runtimes) != 1 {
		return false
	}
	r := s.Runtimes[0]
	if r.Kind != request.Kind || r.Platform != "linux-x64" || r.AutomaticUpdates == nil || !validRuntimeError(r.Error) {
		return false
	}
	if r.Active != nil && (!runtimeVersion.MatchString(r.Active.Version) || r.Active.Binary == "" || len(r.Active.Binary) > 4096) {
		return false
	}
	if r.Previous != "" && !runtimeVersion.MatchString(r.Previous) || r.CheckedAt != "" && !validRuntimeTime(r.CheckedAt) {
		return false
	}
	if r.Latest != nil && (!runtimeVersion.MatchString(r.Latest.Version) || !validRuntimeTime(r.Latest.Since)) {
		return false
	}
	if r.Attempt != nil && !validRuntimeAttempt(r.Attempt) {
		return false
	}
	switch request.Action {
	case "configure":
		return *r.AutomaticUpdates == *request.AutomaticUpdates
	case "cancel":
		return r.Attempt != nil && r.Attempt.ID == request.ID
	}
	return true
}

// ProviderRuntime reads or changes one managed vendor CLI. It never signs in or starts a model.
func (c *Client) ProviderRuntime(ctx context.Context, input ProviderRuntimeRequest) (ProviderRuntimeSnapshot, error) {
	var value ProviderRuntimeSnapshot
	if !validRuntimeRequest(input) {
		return value, &Error{Code: "INVALID_RUNTIME_REQUEST", Message: "Choose a supported runtime operation."}
	}
	res, err := c.request(ctx, "v1/management/runtimes", input, false)
	if err != nil {
		return value, err
	}
	if err = decode(res, &value); err != nil {
		return value, err
	}
	if !validRuntimeSnapshot(value, input) {
		return value, &Error{Code: "INVALID_RESPONSE", Message: "The host returned invalid or mismatched runtime state."}
	}
	return value, nil
}
