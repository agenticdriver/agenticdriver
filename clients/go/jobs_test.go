package agenticdriver

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"
)

func TestJobApprovalConformance(t *testing.T) {
	raw, err := os.ReadFile("../../protocol/fixtures/job-approvals.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Request JobEventsRequest
		Page    json.RawMessage
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	page, err := jobPage(fixture.Page, fixture.Request)
	if err != nil {
		t.Fatal(err)
	}
	if page.Events[0].Approval.Call.Name != "native_command" || page.Events[1].Resolution.Outcome != "approved" {
		t.Fatalf("approval lost: %+v", page.Events)
	}
	if _, err := jobPage(bytes.Replace(fixture.Page, []byte(`"native_command"`), []byte(`"not a name"`), 1), fixture.Request); err == nil {
		t.Fatal("invalid approval accepted")
	}
}
