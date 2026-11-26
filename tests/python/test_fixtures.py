"""Exercise the existing dataset tools in isolation; never regenerate the baseline."""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "test-data"


def run_script(script, *args, cwd, optimized=False):
    command = [sys.executable] + (["-O"] if optimized else []) + [str(FIXTURES / script), *map(str, args)]
    env = {key: value for key, value in os.environ.items() if key != "PYTHONOPTIMIZE"}
    return subprocess.run(command, cwd=cwd, env=env, text=True, capture_output=True)


class FixturesTest(unittest.TestCase):
    def test_baseline_integrity(self):
        inventory = json.loads((FIXTURES / "fixture-integrity.json").read_text())["files"]
        self.assertEqual(len(inventory), 24)
        for path, digest in inventory.items():
            with self.subTest(path=path):
                self.assertEqual(hashlib.sha256((ROOT / path).read_bytes()).hexdigest(), digest)

    def test_validator_works_from_fixture_directory_and_unrelated_directory(self):
        before = (FIXTURES / "VALIDATION-RESULTS.json").read_bytes()
        with tempfile.TemporaryDirectory() as folder:
            for cwd in (FIXTURES, Path(folder)):
                result = run_script("validate_synthetic_data.py", cwd=cwd)
                self.assertEqual(result.returncode, 0, result.stderr)
                report = json.loads(result.stdout)
                self.assertEqual(report["status"], "PASS")
                self.assertEqual(report["tenant_count"], 50)
        self.assertEqual((FIXTURES / "VALIDATION-RESULTS.json").read_bytes(), before)

    def test_generator_reproduces_original_csvs_in_new_directory(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "isolated-fixture"
            result = run_script("generate_synthetic_data.py", "--output-dir", output, cwd=ROOT)
            self.assertEqual(result.returncode, 0, result.stderr)
            for original in (FIXTURES / "csv").glob("*.csv"):
                self.assertEqual((output / "csv" / original.name).read_bytes(), original.read_bytes(), original.name)
            self.assertEqual(json.loads((output / "TestScenarios.json").read_text()), json.loads((FIXTURES / "TestScenarios.json").read_text()))
            manifest = json.loads((output / "manifest.json").read_text())
            self.assertTrue(all((output / path).is_file() for path in manifest["data_files"]))
            report = Path(folder) / "report.json"
            validation = run_script("validate_synthetic_data.py", "--data-dir", output, "--report", report, cwd=Path(folder))
            self.assertEqual(validation.returncode, 0, validation.stderr)
            self.assertEqual(json.loads(report.read_text())["status"], "PASS")

    def test_generator_defaults_to_its_own_directory(self):
        with tempfile.TemporaryDirectory() as folder:
            script = Path(folder) / "tools" / "generate_synthetic_data.py"
            script.parent.mkdir()
            shutil.copy2(FIXTURES / script.name, script)
            result = subprocess.run([sys.executable, str(script)], cwd=folder, text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(len(list((script.parent / "csv").glob("*.csv"))), 20)
            validation = run_script("validate_synthetic_data.py", "--data-dir", script.parent, cwd=Path(folder))
            self.assertEqual(validation.returncode, 0, validation.stderr)

    def test_validator_rejects_corrupted_copy(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder)
            shutil.copytree(FIXTURES / "csv", target / "csv")
            balances = target / "csv" / "ExpectedBalances.csv"
            balances.write_bytes(balances.read_bytes().replace(b"45000", b"45001", 1))
            result = run_script("validate_synthetic_data.py", "--data-dir", target, cwd=ROOT)
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn('"status": "PASS"', result.stdout)

    def test_optimization_cannot_disable_validator_checks(self):
        result = run_script("validate_synthetic_data.py", cwd=ROOT, optimized=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("requires assertions", result.stderr)


if __name__ == "__main__":
    unittest.main()
