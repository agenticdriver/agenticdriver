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

    def test_job_result_carries_its_session(self) -> None:
        fixture = json.loads((Path(__file__).resolve().parents[3] / "protocol/fixtures/job-session.json").read_text())
        self.assertTrue(valid_job_page(fixture["page"], fixture["request"]))
        for change in ({"state": "running"}, {"revision": 0}, {"provider": "another"}):
            page = copy.deepcopy(fixture["page"])
            page["events"][0]["result"]["session"].update(change)
            self.assertFalse(valid_job_page(page, fixture["request"]), change)
