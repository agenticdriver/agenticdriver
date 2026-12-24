import copy
import json
import unittest
from pathlib import Path
from agenticdriver._jobs import valid_job_page

FIXTURE = json.loads((Path(__file__).resolve().parents[3] / "protocol/fixtures/job-approvals.json").read_text())

class Jobs(unittest.TestCase):
    def test_approval_events_conformance(self) -> None:
        self.assertTrue(valid_job_page(FIXTURE["page"], FIXTURE["request"]))
        for change in ({"approval": None}, {"approval": {**FIXTURE["page"]["events"][0]["approval"], "idlePolicy": "later"}}):
            page = copy.deepcopy(FIXTURE["page"])
            page["events"][0].update(change)
            self.assertFalse(valid_job_page(page, FIXTURE["request"]), change)
