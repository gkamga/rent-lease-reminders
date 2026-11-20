"""Regression coverage for commit safeguards, including the actual Git index."""
import importlib.util
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("security_scan", ROOT / "scripts" / "security_scan.py")
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)


class ContentSecurityTest(unittest.TestCase):
    def test_credentials_and_generated_secrets_are_detected_without_echoing_values(self):
        samples = [
            "ghp_" + "A1b2" * 10,
            "AC" + "a1" * 16,
            "AIza" + "b2" * 17 + "z",
            "-----BEGIN " + "PRIVATE KEY-----",
            'AUTH_' + 'TOKEN = "' + "some-generated-secret" + '"',
            'const value = "' + "aB1cD2eF3gH4iJ5" + "kL6mN7oP8qR9sT0uV" + '";',
            "generated value: " + "a1b2c3d4e5f60718" + "293a4b5c6d7e8f90" * 3,
        ]
        for content in samples:
            with self.subTest(kind=content[:4]):
                findings = scanner.scan_text("sample.js", content)
                self.assertTrue(findings)
                self.assertNotIn(content, "\n".join(findings))

    def test_non_synthetic_contacts_and_ssns_are_rejected(self):
        for value in ("resident" + "@" + "mail.com", "+1" + "404" + "1234567", "123" + "-45-" + "6789"):
            self.assertTrue(scanner.scan_text("notes.md", value))

    def test_only_reserved_example_contacts_and_placeholders_are_allowed(self):
        safe = '\n'.join([
            "owner@fixture.test", "person@example.com", "+14045550123", "(478) 555-0199",
            'TWILIO_AUTH_TOKEN="REPLACE_WITH_TWILIO_AUTH_TOKEN"',
            "charge0=rent_charge_by_tid_period",
            "https://www.twilio.com/docs/messaging/compliance/a2p-10dlc",
        ])
        self.assertEqual(scanner.scan_text("example.md", safe), [])

    def test_sensitive_paths_and_data_exports_are_distinct_from_examples(self):
        for path in (".env", ".env.production", ".clasprc.json", ".clasp.prod.json", "private/tenants.json", "client_secret.json", "config/prod.script-properties.json"):
            self.assertTrue(scanner.private_path(path), path)
        for path in (".clasp.json.example", ".claspignore", "config/prod.script-properties.json.example", "src/Code.gs"):
            self.assertFalse(scanner.private_path(path), path)


class IndexSecurityTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name)
        self.git("init", "--quiet")
        self.git("config", "user.name", "Foundation Test")
        self.git("config", "user.email", "test@foundation.test")
        (self.root / "test-data").mkdir()
        (self.root / "test-data" / "fixture-integrity.json").write_text(json.dumps({"files": {}}))
        shutil.copy2(ROOT / ".gitignore", self.root / ".gitignore")
        self.git("add", ".gitignore", "test-data/fixture-integrity.json")

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.root, capture_output=True, text=True, check=True)

    def test_index_is_scanned_even_when_working_copy_is_clean(self):
        note = self.root / "notes.md"
        note.write_text("resident" + "@" + "mail.com")
        self.git("add", "notes.md")
        note.write_text("Safe working copy")
        _, findings = scanner.scan_repository(self.root, staged=True)
        self.assertTrue(any("non-synthetic-email" in item for item in findings))
        self.assertEqual(scanner.scan_repository(self.root)[1], [])

    def test_force_added_credentials_and_exports_are_blocked(self):
        for path in (".env", ".clasp.prod.json", "tenants.csv"):
            (self.root / path).write_text("not-a-secret")
            self.git("add", "--force", path)
        _, findings = scanner.scan_repository(self.root, staged=True)
        self.assertTrue(any(".env: private-file" in item for item in findings))
        self.assertTrue(any(".clasp.prod.json: private-file" in item for item in findings))
        self.assertTrue(any("tenants.csv: unapproved data" in item for item in findings))

    def test_changed_protected_fixture_cannot_be_committed(self):
        import hashlib
        path = "test-data/original.csv"
        fixture = self.root / path
        fixture.write_text("Synthetic fixture")
        digest = hashlib.sha256(fixture.read_bytes()).hexdigest()
        (self.root / "test-data" / "fixture-integrity.json").write_text(json.dumps({"files": {path: digest}}))
        self.git("add", "test-data/fixture-integrity.json")
        fixture.write_text("Changed fixture")
        self.git("add", "--force", path)
        self.assertIn(f"{path}: protected fixture changed", scanner.scan_repository(self.root, staged=True)[1])

    def test_gitignore_keeps_local_configuration_and_real_data_untracked(self):
        for path in (".env", ".clasp.dev.json", "private/records.json", "export.csv", "backup.xlsx", "generated.key"):
            result = subprocess.run(["git", "check-ignore", path], cwd=self.root, capture_output=True)
            self.assertEqual(result.returncode, 0, path)
        self.assertNotEqual(subprocess.run(["git", "check-ignore", ".clasp.json.example"], cwd=self.root, capture_output=True).returncode, 0)

    def test_actual_precommit_hook_blocks_an_unsafe_commit(self):
        (self.root / "scripts").mkdir()
        shutil.copy2(ROOT / "scripts" / "security_scan.py", self.root / "scripts" / "security_scan.py")
        (self.root / ".githooks").mkdir()
        hook = self.root / ".githooks" / "pre-commit"
        shutil.copy2(ROOT / ".githooks" / "pre-commit", hook)
        hook.chmod(0o755)
        self.git("config", "core.hooksPath", ".githooks")
        note = self.root / "notes.md"
        note.write_text("ghp_" + "A1b2" * 10)
        self.git("add", "notes.md", "scripts", ".githooks")
        commit = subprocess.run(["git", "commit", "--quiet", "-m", "Unsafe test"], cwd=self.root, capture_output=True, text=True)
        self.assertNotEqual(commit.returncode, 0)
        self.assertIn("Security scan: FAIL", commit.stdout + commit.stderr)
        note.write_text("Safe synthetic notes")
        self.git("add", "notes.md")
        self.git("commit", "--quiet", "-m", "Safe test")


if __name__ == "__main__":
    unittest.main()
