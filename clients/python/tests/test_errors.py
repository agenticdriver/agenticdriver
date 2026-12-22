import json
import unittest
from pathlib import Path
from agenticdriver import DriverError
from agenticdriver._protocol import valid_error

FIXTURE = json.loads((Path(__file__).resolve().parents[3] / "protocol/fixtures/error-info.json").read_text())

class Errors(unittest.TestCase):
    def test_error_info_conformance(self) -> None:
        for value in FIXTURE["valid"]: self.assertTrue(valid_error(value), value)
        for value in FIXTURE["invalid"]: self.assertFalse(valid_error(value), value)
        plain, limited = (DriverError.from_info(value) for value in FIXTURE["valid"][:2])
        self.assertEqual((plain.resets_at, plain.alternatives), (None, None))
        self.assertEqual((limited.resets_at, limited.alternatives), ("2026-12-22T15:00:00.000Z", ["claude-home", "claude-lab"]))
