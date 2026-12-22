package agenticdriver

import (
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

func TestRuntimeContractConformance(t *testing.T) {
	raw, err := os.ReadFile("../../protocol/fixtures/provider-runtimes.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		ValidRequests   []json.RawMessage `json:"validRequests"`
		InvalidRequests []json.RawMessage `json:"invalidRequests"`
		Snapshot        json.RawMessage   `json:"snapshot"`
		ValidRuntimes   []json.RawMessage `json:"validRuntimes"`
		InvalidRuntimes []json.RawMessage `json:"invalidRuntimes"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	request := func(raw json.RawMessage) bool {
		var r ProviderRuntimeRequest
		if err := json.Unmarshal(raw, &r); err != nil {
			t.Fatal(err)
		}
		return validRuntimeRequest(r)
	}
	for _, r := range fixture.ValidRequests {
		if !request(r) {
			t.Fatalf("valid request rejected: %s", r)
		}
	}
	for _, r := range fixture.InvalidRequests {
		if request(r) {
			t.Fatalf("invalid request accepted: %s", r)
		}
	}
	var snapshot ProviderRuntimeSnapshot
	if err := json.Unmarshal(fixture.Snapshot, &snapshot); err != nil {
		t.Fatal(err)
	}
	status := ProviderRuntimeRequest{Action: "status", Kind: "codex"}
	if !validRuntimeSnapshot(snapshot, status) {
		t.Fatal("valid snapshot rejected")
	}
	wire, _ := json.Marshal(snapshot)
	var before, after any
	json.Unmarshal(fixture.Snapshot, &before)
	json.Unmarshal(wire, &after)
	if !reflect.DeepEqual(before, after) {
		t.Fatalf("snapshot changed on roundtrip: %s", wire)
	}
	runtime := func(raw json.RawMessage) bool {
		var r ProviderRuntimeInfo
		if err := json.Unmarshal(raw, &r); err != nil {
			t.Fatal(err)
		}
		return validRuntimeSnapshot(ProviderRuntimeSnapshot{Version: 2, Runtimes: []ProviderRuntimeInfo{r}}, status)
	}
	for _, r := range fixture.ValidRuntimes {
		if !runtime(r) {
			t.Fatalf("valid runtime rejected: %s", r)
		}
	}
	for _, r := range fixture.InvalidRuntimes {
		if runtime(r) {
			t.Fatalf("invalid runtime accepted: %s", r)
		}
	}
	on, off, id := true, false, snapshot.Runtimes[0].Attempt.ID
	for _, c := range []struct {
		request ProviderRuntimeRequest
		valid   bool
	}{
		{ProviderRuntimeRequest{Action: "cancel", Kind: "codex", ID: id}, true},
		{ProviderRuntimeRequest{Action: "cancel", Kind: "codex", ID: strings.Replace(id, "8", "9", 1)}, false},
		{ProviderRuntimeRequest{Action: "configure", Kind: "codex", AutomaticUpdates: &on}, true},
		{ProviderRuntimeRequest{Action: "configure", Kind: "codex", AutomaticUpdates: &off}, false},
	} {
		if validRuntimeSnapshot(snapshot, c.request) != c.valid {
			t.Fatalf("wrong answer for %s", c.request.Action)
		}
	}
	snapshot.Version = 1
	if validRuntimeSnapshot(snapshot, status) {
		t.Fatal("version 1 snapshot accepted")
	}
}
