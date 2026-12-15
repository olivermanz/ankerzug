"""Update Ankerzug's four release version declarations from the repo root."""

import argparse
import json
import re
import tomllib
from pathlib import Path


VERSION = r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"


def version_fields():
    yield Path("package.json"), r'^  "version": "', lambda data: json.loads(data)["version"]
    yield Path("src-tauri/tauri.conf.json"), r'^  "version": "', lambda data: json.loads(data)["version"]
    yield Path("src-tauri/Cargo.toml"), r'^version = "', lambda data: tomllib.loads(data)["package"]["version"]
    yield (
        Path("src-tauri/Cargo.lock"),
        r'^\[\[package\]\]\r?\nname = "ankerzug"\r?\nversion = "',
        lambda data: next(
            package["version"]
            for package in tomllib.loads(data)["package"]
            if package["name"] == "ankerzug"
        ),
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version", help="Target version in major.minor.patch format")
    target = parser.parse_args().version
    if not re.fullmatch(VERSION, target):
        parser.error("version must be major.minor.patch without a prefix")

    updates = {}
    for path, prefix, read_version in version_fields():
        original = path.read_bytes().decode("utf-8")
        current = read_version(original)
        if current == target:
            continue
        pattern = rf'({prefix}){re.escape(current)}(?=")'
        updated, matches = re.subn(pattern, lambda match: match[1] + target, original, flags=re.MULTILINE)
        if matches != 1 or read_version(updated) != target:
            raise SystemExit(f"Could not identify a unique version declaration in {path}")
        updates[path] = updated.encode("utf-8")

    for path, updated in updates.items():
        path.write_bytes(updated)
    print(f"All four release versions match {target} ({len(updates)} files updated).")


if __name__ == "__main__":
    main()
