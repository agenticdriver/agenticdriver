package agenticdriver

import (
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf16"
)

// ContextInput is either an inline text/image/PDF payload or an app-authorized reference.
// References set ID and Revision; inline payloads set Source and Text or base64 Data.
// No client-side file or URL is fetched implicitly.
type ContextInput struct {
	Type      string         `json:"type"`
	Source    *ContextSource `json:"source,omitempty"`
	ID        string         `json:"id,omitempty"`
	Revision  string         `json:"revision,omitempty"`
	MediaType string         `json:"mediaType"`
	Text      string         `json:"text,omitempty"`
	Data      string         `json:"data,omitempty"`
}
type ContextSource struct {
	ID       string          `json:"id"`
	Revision string          `json:"revision"`
	Title    string          `json:"title,omitempty"`
	URI      string          `json:"uri,omitempty"`
	Location *SourceLocation `json:"location,omitempty"`
}
type SourceLocation struct {
	DocumentID string `json:"documentId,omitempty"`
	Page       *int   `json:"page,omitempty"`
	PageEnd    *int   `json:"pageEnd,omitempty"`
	StartLine  *int   `json:"startLine,omitempty"`
	EndLine    *int   `json:"endLine,omitempty"`
	Section    string `json:"section,omitempty"`
	ThreadID   string `json:"threadId,omitempty"`
	MessageID  string `json:"messageId,omitempty"`
}
type ContextManifest struct {
	ContextSource
	MediaType string `json:"mediaType"`
	Bytes     int    `json:"bytes"`
	SHA256    string `json:"sha256"`
	Origin    string `json:"origin"`
	ExpiresAt string `json:"expiresAt,omitempty"`
}
type ArtifactRequest struct {
	Name      string `json:"name"`
	MediaType string `json:"mediaType"`
}

// DraftArtifact is the requested artifact or a file a sandboxed run made. A file is named by
// its path in the run's folder; check it before using it as a path.
type DraftArtifact struct {
	ArtifactRequest
	ID      string `json:"id"`
	Status  string `json:"status"`
	Content string `json:"content"`
	// Encoding is "base64" when Content is not the text itself.
	Encoding  string   `json:"encoding,omitempty"`
	SHA256    string   `json:"sha256"`
	SourceIDs []string `json:"sourceIds"`
}

// OmittedArtifacts counts files a sandboxed run made that did not fit the limits.
type OmittedArtifacts struct {
	Count int      `json:"count"`
	Names []string `json:"names"`
}

// RemovedFiles counts files a sandboxed run deleted from its folder. Names may be shorter.
type RemovedFiles struct {
	Count int      `json:"count"`
	Names []string `json:"names"`
}

// UsedSetupProfile is what a setup profile made available to a sandboxed run. Rules is the
// rules file that was loaded, or nil when the profile has none for this agent.
type UsedSetupProfile struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Version string   `json:"version"`
	Skills  []string `json:"skills"`
	Rules   *string  `json:"rules"`
}

var artifactMediaPattern = regexp.MustCompile(`^[a-z]+/[a-z0-9.+-]+$`)
var sourceIDPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$`)
var digestPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)
var artifactIDPattern = regexp.MustCompile(`^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$`)
var uriPattern = regexp.MustCompile(`^(https|app)://[^\s]+$`)

func boundedText(data []byte, max int, empty bool) bool {
	value, ok := stringValue(data)
	return ok && (empty || value != "") && len(utf16.Encode([]rune(value))) <= max
}

// artifactName accepts a relative path without an empty, "." or ".." part, backslash or
// control character.
func artifactName(data []byte) bool {
	name, _ := stringValue(data)
	if !boundedText(data, 512, false) || strings.ContainsFunc(name, func(r rune) bool { return r < 32 || r == '\\' }) {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if part == "" || part == "." || part == ".." {
			return false
		}
	}
	return true
}
func namesValid(raw json.RawMessage, limit int) bool {
	value, ok := object(raw)
	var names []json.RawMessage
	if !ok || !numberValue(value["count"], true, true) || json.Unmarshal(value["names"], &names) != nil || names == nil || len(names) > limit {
		return false
	}
	for _, name := range names {
		if !artifactName(name) {
			return false
		}
	}
	return true
}
func profileValid(raw json.RawMessage) bool {
	value, ok := object(raw)
	var skills []json.RawMessage
	if !ok || !matches(value["id"], sourceIDPattern) || !boundedText(value["name"], 100, false) || !boundedText(value["version"], 128, false) || json.Unmarshal(value["skills"], &skills) != nil || skills == nil || len(skills) > 100 {
		return false
	}
	for _, skill := range skills {
		if !matches(skill, sourceIDPattern) {
			return false
		}
	}
	return string(value["rules"]) == "null" || boundedText(value["rules"], 100, false)
}
func matches(data []byte, pattern *regexp.Regexp) bool {
	value, ok := stringValue(data)
	return ok && pattern.MatchString(value)
}
func mediaValid(value string) bool {
	switch value {
	case "text/plain", "text/markdown", "image/png", "image/jpeg", "image/webp", "application/pdf":
		return true
	}
	return false
}
func mediaCatalogValid(data []byte) bool {
	value, ok := object(data)
	if !ok {
		return false
	}
	for _, raw := range value {
		var media []json.RawMessage
		if json.Unmarshal(raw, &media) != nil || media == nil || len(media) > 6 {
			return false
		}
		for _, entry := range media {
			text, ok := stringValue(entry)
			if !ok || !mediaValid(text) {
				return false
			}
		}
	}
	return true
}
func sourceValid(data []byte) bool {
	value, ok := object(data)
	if !ok || !matches(value["id"], sourceIDPattern) || !matches(value["revision"], sourceIDPattern) || !matches(value["sha256"], digestPattern) {
		return false
	}
	media, _ := stringValue(value["mediaType"])
	origin, _ := stringValue(value["origin"])
	if !mediaValid(media) || (origin != "inline" && origin != "reference" && origin != "retrieval") || !numberValue(value["bytes"], true, true) {
		return false
	}
	var size float64
	_ = json.Unmarshal(value["bytes"], &size)
	if size > 33554432 {
		return false
	}
	if raw, present := value["title"]; present && !boundedText(raw, 256, true) {
		return false
	}
	if raw, present := value["uri"]; present {
		if !boundedText(raw, 2048, false) || !matches(raw, uriPattern) {
			return false
		}
		text, _ := stringValue(raw)
		uri, err := url.Parse(text)
		if err != nil || uri.User != nil {
			return false
		}
	}
	if raw, present := value["expiresAt"]; present {
		text, ok := stringValue(raw)
		_, err := time.Parse(time.RFC3339Nano, text)
		if !ok || err != nil {
			return false
		}
	}
	if raw, present := value["location"]; present {
		location, ok := object(raw)
		if !ok {
			return false
		}
		for _, key := range []string{"documentId", "threadId", "messageId"} {
			if data, exists := location[key]; exists && !matches(data, sourceIDPattern) {
				return false
			}
		}
		if data, exists := location["section"]; exists && !boundedText(data, 256, true) {
			return false
		}
		for _, key := range []string{"page", "pageEnd", "startLine", "endLine"} {
			if data, exists := location[key]; exists {
				var n float64
				if !numberValue(data, true, true) || json.Unmarshal(data, &n) != nil || n > 1000000 {
					return false
				}
			}
		}
		for _, pair := range [][2]string{{"page", "pageEnd"}, {"startLine", "endLine"}} {
			if raw, exists := location[pair[1]]; exists {
				var start, end float64
				_ = json.Unmarshal(raw, &end)
				if json.Unmarshal(location[pair[0]], &start) != nil || start == 0 || end < start {
					return false
				}
			}
		}
	}
	return true
}
func contextResultValid(value wireObject) bool {
	ids := map[string]bool{}
	if raw, present := value["sources"]; present {
		var sources []json.RawMessage
		if json.Unmarshal(raw, &sources) != nil || sources == nil || len(sources) > 16 {
			return false
		}
		for _, raw := range sources {
			if !sourceValid(raw) {
				return false
			}
			source, _ := object(raw)
			id, _ := stringValue(source["id"])
			if ids[id] {
				return false
			}
			ids[id] = true
		}
	}
	if raw, present := value["omittedArtifacts"]; present && !namesValid(raw, 20) {
		return false
	}
	if raw, present := value["removedFiles"]; present && !namesValid(raw, 200) {
		return false
	}
	if raw, present := value["profile"]; present && !profileValid(raw) {
		return false
	}
	if raw, present := value["artifacts"]; present {
		var artifacts []json.RawMessage
		if json.Unmarshal(raw, &artifacts) != nil || artifacts == nil || len(artifacts) > 33 {
			return false
		}
		for _, raw := range artifacts {
			artifact, ok := object(raw)
			if !ok || !artifactName(artifact["name"]) || !boundedText(artifact["content"], 1400000, true) || !matches(artifact["id"], artifactIDPattern) || !matches(artifact["sha256"], digestPattern) {
				return false
			}
			status, _ := stringValue(artifact["status"])
			if status != "draft" || !boundedText(artifact["mediaType"], 127, false) || !matches(artifact["mediaType"], artifactMediaPattern) {
				return false
			}
			if raw, present := artifact["encoding"]; present {
				if encoding, _ := stringValue(raw); encoding != "base64" {
					return false
				}
			}
			var refs []json.RawMessage
			if json.Unmarshal(artifact["sourceIds"], &refs) != nil || refs == nil || len(refs) > 16 {
				return false
			}
			used := map[string]bool{}
			for _, raw := range refs {
				id, ok := stringValue(raw)
				if !ok || !ids[id] || used[id] {
					return false
				}
				used[id] = true
			}
		}
	}
	return true
}
