import json
import unittest
from pathlib import Path
from typing import Any, cast
from agenticdriver import DriverError
from agenticdriver.setup import ProviderSetupRequest, setup_request, setup_snapshot

FIXTURE = json.loads((Path(__file__).resolve().parents[3] / "protocol/fixtures/provider-setup.json").read_text())

class ProviderSetup(unittest.TestCase):
    def test_submit_and_interaction_union_conformance(self) -> None:
        for request in FIXTURE["validRequests"]:
            self.assertEqual(setup_request(request), request)
        for request in FIXTURE["invalidRequests"]:
            with self.assertRaises(DriverError, msg=json.dumps(request)): setup_request(request)
        with self.assertRaises(DriverError):
            setup_request(cast(Any, {"action": "submit", "id": FIXTURE["validRequests"][1]["id"], "code": "x" * 2049}))
        listing = cast(ProviderSetupRequest, {"action": "list"})
        self.assertEqual(setup_snapshot(FIXTURE["snapshot"], listing), FIXTURE["snapshot"])
        first = FIXTURE["snapshot"]["attempts"][0]
        one = {"version": 2, "attempts": [first]}
        submit = cast(ProviderSetupRequest, {"action": "submit", "id": first["id"], "code": "one-time#Code_8842"})
        self.assertEqual(setup_snapshot(one, submit), one)
        invalid = [{**one, "version": 1}, {**one, "attempts": [{**first, "method": "Codex_Device"}]}]
        invalid += [{**one, "attempts": [{**first, "interaction": i}]} for i in FIXTURE["invalidInteractions"]]
        for value in invalid:
            with self.assertRaises(DriverError, msg=json.dumps(value)): setup_snapshot(value, listing)
