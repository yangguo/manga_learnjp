# Manga pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce a verified, optionally uploaded study archive for each input volume.

**Architecture:** A local CLI owns resumable stages; shared reader modules own parsing, validation and export. A repository Skill delegates execution to the CLI.

**Tech Stack:** Node 22, TypeScript, tsx, Vitest, zip.js, google-colab-cli, Google Drive API.

**Spec:** [漫画卷处理](../specs/2026-12-13-manga-pipeline.md)

## Global Constraints

Read-only preview by default. Explicit --run for processing and --upload for transfer. No application credentials in archives or logs. Use only local spy1 data and test doubles for acceptance unless a live run is requested.

## Review Focus

1. Same filename, different book: isolate checkpoints.
2. Malformed ZIP or missing page: fail before paid inference.
3. Parallel requests near budget: reserve before dispatch and retain uncertain charges.
4. Valid translations but invalid predicates: retry only rejected entries.
5. Drive accepted the final chunk but response vanished: verify original ID before retry.

### Task 1: Source and workspace

- [x] In scripts/manga.test.ts test preview with no writes/network, equal names with distinct data, missing images, unsafe paths and interrupted conversion. Run npx vitest run scripts/manga.test.ts and observe failures.
- [x] Register scripts/manga.ts in package.json. Implement prepareVolume(input: string) in scripts/manga-source.ts. Use a per-volume lock, content fingerprint, atomic writes and validated OCR reuse. Extend scripts/process-mokuro-colab.sh for numerically sorted image ZIPs and safe session cleanup. Accept existing OCR without Colab.
- [x] Re-run targeted tests and bash -n scripts/process-mokuro-colab.sh.

### Task 2: Analysis and export

- [x] Add failing fixtures for mixed version caches, malformed predicates, concurrent budget reservations, interrupted saves, suspicious OCR and ZIP round trips in scripts/manga.test.ts.
- [x] In scripts/manga-analysis.ts reuse planBookJobs, bubble validation and JLPT calibration. Meter every response, reserve upcoming costs, reduce concurrency on rate limits, bound retries, stop on credentials/balance errors and persist pending IDs. Avoid global fetch overrides.
- [x] In scripts/manga.ts export via exportArchive, reopen via openArchive and compare images, source text, note keys and predicate records. Reuse a verified archive only if inputs and notes still match. Report incomplete work with nonzero exit.
- [x] Run targeted tests and preview the requested spy1 sample (pages 24, 30, 38); require full sample coverage and zero paid requests.

### Task 3: Google Drive

- [x] In scripts/manga-drive.test.ts simulate 308 resume, lost final response, expired authorization, non-private files, digest mismatch and name collisions.
- [x] In scripts/manga-drive.ts persist a generated file ID and private upload session per archive digest. Use OAuth, probe the saved offset, verify Drive size, checksum and sharing before recording success. Document first-time setup in README.md.
- [x] Run npx vitest run scripts/manga-drive.test.ts with no external writes.

### Task 4: Skill and acceptance

- [x] Create .agents/skills/manga-pipeline/SKILL.md with preview, paid execution, upload, exception handling and reporting examples. Validate using Skill Creator.
- [x] Run the three-page spy1 sample twice offline; verify no paid requests, unchanged source and reusable output. Exercise the exported ZIP as input. Do not overwrite the prior spy1 ZIP.
- [x] Run npm test, npm run lint, npm run build, npm run check:docs and git diff --check. Review staged and untracked deliverables separately from ignored private output. Report any untested live service paths.
