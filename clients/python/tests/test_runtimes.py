import json
import unittest
from pathlib import Path
from typing import cast
from agenticdriver import DriverError
from agenticdriver.runtimes import ProviderRuntimeRequest, runtime_request, runtime_snapshot

FIXTURE = json.loads((Path(__file__).resolve().parents[3] / "protocol/fixtures/provider-runtimes.json").read_text())

class ProviderRuntimes(unittest.TestCase):
    def test_runtime_contract_conformance(self) -> None:
        for request in FIXTURE["validRequests"]:
            self.assertEqual(runtime_request(request), request)
        for request in FIXTURE["invalidRequests"]:
            with self.assertRaises(DriverError, msg=json.dumps(request)): runtime_request(request)
        status = cast(ProviderRuntimeRequest, {"action": "status", "kind": "codex"})
        snapshot = FIXTURE["snapshot"]
        self.assertEqual(runtime_snapshot(snapshot, status), snapshot)
        for runtime in FIXTURE["validRuntimes"]:
            value = {"version": 2, "runtimes": [runtime]}
            self.assertEqual(runtime_snapshot(value, status), value)
        for value in [{**snapshot, "version": 1}, {**snapshot, "runtimes": []}, *({"version": 2, "runtimes": [r]} for r in FIXTURE["invalidRuntimes"])]:
            with self.assertRaises(DriverError, msg=json.dumps(value)): runtime_snapshot(value, status)
        attempt = snapshot["runtimes"][0]["attempt"]["id"]
        for request, accepted in [
            ({"action": "cancel", "kind": "codex", "id": attempt}, True),
            ({"action": "cancel", "kind": "codex", "id": attempt.replace("8", "9", 1)}, False),
            ({"action": "configure", "kind": "codex", "automaticUpdates": True}, True),
            ({"action": "configure", "kind": "codex", "automaticUpdates": False}, False),
        ]:
            if accepted: runtime_snapshot(snapshot, cast(ProviderRuntimeRequest, request))
            else:
                with self.assertRaises(DriverError): runtime_snapshot(snapshot, cast(ProviderRuntimeRequest, request))
