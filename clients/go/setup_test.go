package agenticdriver

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

type setupFixture struct {
	ValidRequests       []json.RawMessage `json:"validRequests"`
	InvalidRequests     []json.RawMessage `json:"invalidRequests"`
	Snapshot            json.RawMessage   `json:"snapshot"`
	InvalidInteractions []json.RawMessage `json:"invalidInteractions"`
}

func TestSetupSubmitAndInteractionUnionConformance(t *testing.T) {
	raw, err := os.ReadFile("../../protocol/fixtures/provider-setup.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture setupFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	request := func(raw json.RawMessage) ProviderSetupRequest {
		var r ProviderSetupRequest
		if err := json.Unmarshal(raw, &r); err != nil {
			t.Fatal(err)
		}
		return r
	}
	for _, r := range fixture.ValidRequests {
		if !validSetupRequest(request(r)) {
			t.Fatalf("valid request rejected: %s", r)
		}
	}
	for _, r := range fixture.InvalidRequests {
		if validSetupRequest(request(r)) {
			t.Fatalf("invalid request accepted: %s", r)
		}
	}
	var snapshot ProviderSetupSnapshot
	if err := json.Unmarshal(fixture.Snapshot, &snapshot); err != nil {
		t.Fatal(err)
	}
	list := ProviderSetupRequest{Action: "list"}
	if !validSetupSnapshot(snapshot, list) {
		t.Fatal("valid snapshot rejected")
	}
	wire, _ := json.Marshal(snapshot)
	var before, after any
	json.Unmarshal(fixture.Snapshot, &before)
	json.Unmarshal(wire, &after)
	if !reflect.DeepEqual(before, after) {
		t.Fatalf("snapshot changed on roundtrip: %s", wire)
	}
	first := snapshot.Attempts[0]
	one := ProviderSetupSnapshot{Version: 2, Attempts: []ProviderSetupAttempt{first}}
	if !validSetupSnapshot(one, ProviderSetupRequest{Action: "submit", ID: first.ID, Code: "one-time#Code_8842"}) {
		t.Fatal("submit response rejected")
	}
	stale := one
	stale.Version = 1
	if validSetupSnapshot(stale, list) {
		t.Fatal("version 1 snapshot accepted")
	}
	badMethod := first
	badMethod.Method = "Codex_Device"
	if validSetupSnapshot(ProviderSetupSnapshot{Version: 2, Attempts: []ProviderSetupAttempt{badMethod}}, list) {
		t.Fatal("invalid method id accepted")
	}
	for _, raw := range fixture.InvalidInteractions {
		var interaction ProviderSetupInteraction
		if err := json.Unmarshal(raw, &interaction); err != nil {
			t.Fatal(err)
		}
		attempt := first
		attempt.Interaction = &interaction
		if validSetupSnapshot(ProviderSetupSnapshot{Version: 2, Attempts: []ProviderSetupAttempt{attempt}}, list) {
			t.Fatalf("invalid interaction accepted: %s", raw)
		}
	}
}
