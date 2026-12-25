import json
import unittest
from pathlib import Path
from typing import get_type_hints
from agenticdriver import RunRequest
from agenticdriver._context import valid_context_result
from agenticdriver._protocol import valid_timestamp

FIXTURE = json.loads((Path(__file__).resolve().parents[3] / "protocol/fixtures/sandboxed-run.json").read_text())

class Sandboxed(unittest.TestCase):
    def test_returned_files_conformance(self) -> None:
        self.assertLessEqual(set(FIXTURE["request"]), set(get_type_hints(RunRequest)))
        result = FIXTURE["result"]
        self.assertTrue(valid_context_result(result, valid_timestamp))
        for change in FIXTURE["invalidArtifacts"]:
            value = {**result, "artifacts": [{**result["artifacts"][0], **change}]}
            self.assertFalse(valid_context_result(value, valid_timestamp), change)
        for omitted in FIXTURE["invalidOmitted"]:
            for field in ("omittedArtifacts", "removedFiles"):
                self.assertFalse(valid_context_result({**result, field: omitted}, valid_timestamp), omitted)
        for change in FIXTURE["invalidProfiles"]:
            self.assertFalse(valid_context_result({**result, "profile": {**result["profile"], **change}}, valid_timestamp), change)
        self.assertFalse(valid_context_result({**result, "artifacts": result["artifacts"] * 17}, valid_timestamp))
