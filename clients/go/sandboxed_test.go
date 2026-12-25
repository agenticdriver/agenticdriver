package agenticdriver

import (
	"encoding/json"
	"maps"
	"os"
	"reflect"
	"testing"
)

func TestSandboxedRunConformance(t *testing.T) {
	raw, err := os.ReadFile("../../protocol/fixtures/sandboxed-run.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Request, Result                                   map[string]any
		InvalidArtifacts, InvalidOmitted, InvalidProfiles []map[string]any
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	encode := func(value any) []byte {
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	var sent map[string]any
	request := Request{Provider: "my-codex", Model: "gpt-6-luna", Input: "Read brief.md and make a logo as logo.svg and logo.png.", Mode: "sandboxed", Workspace: "brand-brief", WorkspaceCopy: true, Profile: "brand-setup"}
	if err := json.Unmarshal(encode(request), &sent); err != nil || !reflect.DeepEqual(sent, fixture.Request) {
		t.Fatalf("request: %v %v", sent, err)
	}
	var result Result
	if err := json.Unmarshal(encode(fixture.Result), &result); err != nil {
		t.Fatal(err)
	}
	if result.Artifacts[0].Encoding != "" || result.Artifacts[1].Encoding != "base64" || result.OmittedArtifacts.Count != 2 || result.RemovedFiles.Names[0] != "logo/draft.svg" || result.Profile.Version != "v1.a1b2c3" || result.Profile.Rules != nil {
		t.Fatalf("returned files lost: %+v", result)
	}
	artifact := fixture.Result["artifacts"].([]any)[0].(map[string]any)
	for _, change := range fixture.InvalidArtifacts {
		changed, value := maps.Clone(artifact), maps.Clone(fixture.Result)
		maps.Copy(changed, change)
		value["artifacts"] = []any{changed}
		if json.Unmarshal(encode(value), new(Result)) == nil {
			t.Fatalf("invalid artifact accepted: %v", change)
		}
	}
	for _, omitted := range fixture.InvalidOmitted {
		for _, field := range []string{"omittedArtifacts", "removedFiles"} {
			value := maps.Clone(fixture.Result)
			value[field] = omitted
			if json.Unmarshal(encode(value), new(Result)) == nil {
				t.Fatalf("invalid %s accepted: %v", field, omitted)
			}
		}
	}
	for _, change := range fixture.InvalidProfiles {
		profile, value := maps.Clone(fixture.Result["profile"].(map[string]any)), maps.Clone(fixture.Result)
		maps.Copy(profile, change)
		value["profile"] = profile
		if json.Unmarshal(encode(value), new(Result)) == nil {
			t.Fatalf("invalid profile accepted: %v", change)
		}
	}
}
