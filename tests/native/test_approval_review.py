import contextlib
import importlib.util
import io
from pathlib import Path
import sys
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
spec = importlib.util.spec_from_file_location("approval_review", HERE / "approval_review.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
sys.path.pop(0)

PACKAGE = "org.nostrocket.hypergolic.identityfixture"
SELECTED = "npub1ccz8l9zpa47k6vz9gphftsrumpw80rjt3nhnefat4symjhrsnmjs38mnyd"


def row(*, text="", depth=0):
    return {"resource-id": "", "package": PACKAGE, "_webview-depth": depth, "enabled": "true",
            "bounds": "[10,10][110,60]", "text": text}


def review(**changes):
    shown = {"action": "Publish a note", "identity": SELECTED, "content": module.NOTE,
             "destinations": "\n".join(module.DESTINATIONS), "source": module.SOURCE, **changes}
    return [row(text=text) for text in shown.values()]


class ApprovalReviewHelpers(unittest.TestCase):
    def test_selected_npub_requires_canonical_public_value(self):
        self.assertEqual(module.public_npub(SELECTED), SELECTED)
        for value in ("", "nsec1" + "q" * 58, SELECTED[:-1], SELECTED + "q", "npub1" + "1" * 58):
            with self.subTest(value=value), self.assertRaises(ValueError):
                module.public_npub(value)

    def test_the_review_must_show_every_exact_field(self):
        self.assertEqual(module.exact_review(review(), SELECTED)["content"], module.NOTE)
        for field, wrong in (("action", "Sign an event"), ("identity", "npub1" + "q" * 58), ("content", "Another note"),
                             ("destinations", module.DESTINATIONS[0]), ("source", module.SOURCE[:-1] + "e")):
            with self.subTest(field=field), self.assertRaisesRegex(RuntimeError, "exact " + field):
                module.exact_review(review(**{field: wrong}), SELECTED)

    def test_a_napplet_cannot_supply_the_review(self):
        with self.assertRaises(RuntimeError):
            module.exact_review([dict(node, **{"_webview-depth": 1}) for node in review()], SELECTED)

    def test_the_exact_event_names_its_own_request(self):
        event = row(text='{"tags":[["t","hypergolic-approval-lab"],["test-sequence","3"]]}')
        self.assertIs(module.shows_request(3)([event]), event)
        self.assertIsNone(module.shows_request(4)([event]))

    def test_cli_rejects_existing_output_and_never_loads_device_driver(self):
        with __import__("tempfile").TemporaryDirectory() as temporary:
            output = Path(temporary) / "existing"
            output.mkdir()
            argv = ["--source", temporary, "--serial", "emulator-5556", "--expected-apk-sha256", "a" * 64,
                    "--selected-npub", SELECTED, "--output", str(output), module.ApprovalReview.scenario]
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                module.main(argv)


if __name__ == "__main__":
    unittest.main()
