#!/usr/bin/env python3
"""Offline commit guard: secrets, contact PII, private files, and fixture integrity.

The hook scans index blobs, including force-added ignored files. Diagnostics never
print matched values. Full scans include tracked and nonignored untracked files.
"""
import argparse
import hashlib
import json
import math
import re
import subprocess
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INTEGRITY = "test-data/fixture-integrity.json"
PRIVATE_DIRS = {
    "private", "real-data", "data", "imports", "exports", "backups", "secrets",
    "credentials", ".aws", ".gcloud",
}
GENERATED_DIRS = {".git", "node_modules", "coverage", "__pycache__", ".venv", "artifacts", "tmp"}
DATA_SUFFIXES = {".csv", ".tsv", ".xls", ".xlsx", ".zip", ".db", ".sqlite", ".bak", ".pdf"}
SECRET_PATTERNS = {
    "private-key": r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----",
    "google-api-key": r"\bAIza[0-9A-Za-z_-]{35}\b",
    "google-oauth-token": r"\bya29\.[0-9A-Za-z_-]+",
    "github-token": r"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b",
    "twilio-identifier": r"\b(?:AC|SK|MG)[a-fA-F0-9]{32}\b",
    "aws-access-key": r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b",
    "jwt": r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b",
}
EMAIL = re.compile(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}\b")
PHONE = re.compile(r"(?<!\w)(?:\+[1-9]\d{7,14}|(?:\+1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]\d{3}[ .-]\d{4})(?!\d)")
ASSIGNMENT = re.compile(
    r'''(?i)[\w-]*(?:secret|token|password|api[_-]?key|private[_-]?key)[\w-]*["']?\s*[:=]\s*["']([^"'\r\n]+)["']'''
)


def private_path(path):
    """Examples remain scannable; populated local configuration cannot be staged."""
    p = Path(path)
    name = p.name.lower()
    if any(part.lower() in PRIVATE_DIRS for part in p.parts):
        return True
    if name.endswith(".example"):
        return False
    return (
        name.startswith((".clasprc", ".env"))
        or (name.startswith(".clasp") and name.endswith(".json"))
        or name in {".npmrc", ".ds_store"}
        or name.endswith((".local.json", ".script-properties.json", ".pem", ".key", ".p12", ".pfx"))
        or (name.endswith(".json") and any(word in name for word in ("credential", "client_secret", "service-account")))
    )


def placeholder(value):
    return value.startswith(("REPLACE_WITH_", "${", "<")) or value in {"", "[REDACTED]"}


def scan_text(path, content):
    findings = []
    for number, line in enumerate(content.splitlines(), 1):
        rules = {rule for rule, pattern in SECRET_PATTERNS.items() if re.search(pattern, line)}
        for match in EMAIL.finditer(line):
            domain = match.group().rsplit("@", 1)[1].lower()
            if not (domain.endswith((".test", ".invalid", ".example")) or domain in {"example.com", "example.org", "example.net"}):
                rules.add("non-synthetic-email")
        for match in PHONE.finditer(line):
            digits = re.sub(r"\D", "", match.group())
            if len(digits) == 10:
                digits = "1" + digits
            if not (len(digits) == 11 and digits.startswith("1") and digits[4:9] == "55501"):
                rules.add("non-synthetic-phone")
        if re.search(r"\b\d{3}-\d{2}-\d{4}\b", line):
            rules.add("possible-ssn")
        def safe_assignment(value):
            # Lockfile dependency names can contain "token" or "password".
            return placeholder(value) or (
                path == "package-lock.json" and re.fullmatch(r"[~^]?\d+\.\d+\.\d+(?:[-+][\w.-]+)?", value)
            )

        if any(not safe_assignment(match.group(1)) for match in ASSIGNMENT.finditer(line)):
            rules.add("secret-value")
        # Catch generated opaque values even when not named as credentials.
        if path not in {INTEGRITY, "package-lock.json"}:
            for match in re.finditer(r"(?<![\w./+=-])([A-Za-z0-9_+/=-]{32,})(?![\w./+=-])", line):
                value = match.group(1)
                if "=" in value.rstrip("="):
                    continue  # A code assignment, rather than an opaque token.
                entropy = -sum((n / len(value)) * math.log2(n / len(value)) for n in Counter(value).values())
                if not placeholder(value) and entropy >= 3.5 and re.search(r"\d", value):
                    rules.add("opaque-secret")
        findings.extend(f"{path}:{number}: {rule}" for rule in sorted(rules))
    return findings


def git(root, *args):
    return subprocess.run(["git", *args], cwd=root, capture_output=True, check=True).stdout


def scan_repository(root=ROOT, staged=False):
    root = Path(root).resolve()
    try:
        is_repo = Path(git(root, "rev-parse", "--show-toplevel").decode().strip()).resolve() == root
    except (subprocess.CalledProcessError, FileNotFoundError):
        is_repo = False
    if staged and not is_repo:
        raise ValueError("Index scan requires a Git repository.")

    if is_repo:
        args = ["ls-files", "-z", "--cached"]
        if not staged:
            args += ["--others", "--exclude-standard"]
        candidates = sorted(set(git(root, *args).decode().strip("\0").split("\0")) - {""})
    else:
        candidates = []
        for path in root.rglob("*"):
            relative = path.relative_to(root).as_posix()
            if any(part in GENERATED_DIRS for part in path.relative_to(root).parts) or private_path(relative):
                continue
            if path.is_file() or path.is_symlink():
                candidates.append(relative)

    def read(path):
        return git(root, "show", f":{path}") if staged else (root / path).read_bytes()

    try:
        protected = json.loads(read(INTEGRITY))["files"]
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        raise ValueError("Protected fixture inventory is missing or invalid.") from error
    findings = []
    for path, digest in protected.items():
        if path not in candidates:
            findings.append(f"{path}: protected fixture missing")
        elif hashlib.sha256(read(path)).hexdigest() != digest:
            findings.append(f"{path}: protected fixture changed")

    for path in candidates:
        if private_path(path):
            findings.append(f"{path}: private-file")
            continue
        if (root / path).is_symlink():
            findings.append(f"{path}: symlink is not permitted")
            continue
        if Path(path).suffix.lower() in DATA_SUFFIXES and path not in protected:
            findings.append(f"{path}: unapproved data or binary export")
            continue
        data = read(path)
        if path in protected and Path(path).suffix == ".xlsx":
            continue  # The original validated binary is pinned byte-for-byte.
        try:
            content = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            findings.append(f"{path}: unapproved binary file")
            continue
        if "\0" in content:
            findings.append(f"{path}: unapproved binary file")
            continue
        findings.extend(scan_text(path, content))
    return candidates, findings


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--staged", action="store_true", help="Scan the entire Git index, not working files.")
    args = parser.parse_args()
    try:
        paths, findings = scan_repository(staged=args.staged)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        raise SystemExit(f"Security scan failed: {error}") from error
    if findings:
        print("Security scan: FAIL (matched values withheld)")
        print("\n".join(findings))
        raise SystemExit(1)
    print(f"Security scan: PASS ({len(paths)} files; protected fixtures unchanged)")


if __name__ == "__main__":
    main()
