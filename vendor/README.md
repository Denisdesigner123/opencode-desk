# Vendored third-party code

## oc-codex-multi-auth

- Upstream: https://github.com/ndycode/oc-codex-multi-auth
- Version/tag: `v6.35.0`
- Commit: `6f3bd9ea37072cd0226539c3e8e03e7c76ecd2ae`
- License: MIT (see `oc-codex-multi-auth/LICENSE`; copyright ndycode)
- Copied: 2026-12-20

This directory contains the upstream source tree for further rework inside OpenCode Desk. The upstream `test/` directory is intentionally not vendored: its 231 `.test.ts` files are picked up by the root `node --test` discovery and require upstream dev dependencies; fetch them from the upstream tag when running the upstream suite. One production helper was renamed (`lib/storage/test-home-guard.ts` → `lib/storage/storage-write-guard.ts`, imports updated) so the repository root `node --test` does not mistake it for a test file. Desk does not yet import or install this vendored copy automatically; the existing `oc-codex-multi-auth` package/runtime remains authoritative until the integration is implemented and verified.
