---
name: ankerzug-bump-version
description: Bump the Ankerzug desktop application release version in its frontend, Tauri, and Rust package metadata. Use for explicit Ankerzug release version bumps, including patch, minor, and major bumps.
---

# Bump the Ankerzug release version

1. Work from the Ankerzug repository root and check `git status --short`. Use the requested version, dropping a leading `v` if supplied. For a requested patch, minor, or major increment, derive the target from the current matching release versions. If the increment is unspecified, use a patch bump. If the files disagree and there is no explicit target, resolve the intended baseline before incrementing.
2. Run `python3 .agents/skills/ankerzug-bump-version/scripts/bump_version.py <version>` with Python 3.11 or newer. It updates `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, and the `ankerzug` package entry in `src-tauri/Cargo.lock`. The app version is independent of database, backup, exchange-format, and dependency versions.
3. Run `git diff --check` and review the diff for the four files. The helper validates the four values with the same version format and parsed fields as the `Verify matching release versions` step in `.github/workflows/ci.yml`. If the release workflow has moved those fields, follow the current workflow and update the helper.

A version bump authorizes local edits and verification. Commits, pushes, tags, and publishing require separate user direction. Successful builds on `main` publish through GitHub Actions under the release policy in `TECHSTACK.md`.
