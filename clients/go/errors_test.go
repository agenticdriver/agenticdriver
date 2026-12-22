package agenticdriver

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

func TestErrorInfoConformance(t *testing.T) {
	raw, err := os.ReadFile("../../protocol/fixtures/error-info.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct{ Valid, Invalid []json.RawMessage }
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	for _, value := range fixture.Invalid {
		if errorValid(value) {
			t.Fatalf("invalid error accepted: %s", value)
		}
	}
	for _, value := range fixture.Valid {
		var failure Error
		if err := json.Unmarshal(value, &failure); err != nil {
			t.Fatalf("%s: %v", value, err)
		}
		if failure.ResetsAt != "" && !reflect.DeepEqual(failure.Alternatives, []string{"claude-home", "claude-lab"}) {
			t.Fatalf("limit details lost: %s", value)
		}
	}
}
