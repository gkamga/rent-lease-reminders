#!/usr/bin/env python3
"""Parse repository Python sources without generating bytecode or running them."""
import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
paths = sorted(
    path for folder in ("scripts", "tests", "test-data")
    for path in (ROOT / folder).rglob("*.py")
)
for path in paths:
    ast.parse(path.read_text(encoding="utf-8"), filename=str(path.relative_to(ROOT)))
print(f"Python syntax: PASS ({len(paths)} files)")
