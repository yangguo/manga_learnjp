# Mokuro Local Library Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Open a previously imported manga and continue reading with persisted notes.

**Architecture:** An IndexedDB repository stores original blobs and independently updated per-page notes, predicate supplements and progress. The existing reader import path remains responsible for validation, rendering and export; the shelf wraps it with persistence and selection.

**Tech Stack:** TypeScript, React, IndexedDB, Web Crypto, Vitest, existing ZIP reader.

**Spec:** [本地书架](../specs/2026-12-19-mokuro-local-library-design.md)

## Global Constraints

Same origin/browser/device; no cloud upload or paid calls. Preserve the current reader layout and export, and existing directory write behavior. Use the existing spy1 three-page sample, not a new whole-book analysis.

## Review Focus

1. Identically named different books do not share progress or analyses.
2. Duplicate import never replaces a fresher saved page with stale ZIP notes.
3. Quota or aborted transaction never publishes an unusable book.
4. Late completion after switching or deleting a book never affects a different book.
5. Reload followed by cached bubble lookup does not cause a paid model call.

### Task 1: Repository and identity

**Files:** Create `src/lib/mokuro-library.ts`, `src/lib/mokuro-library.test.ts`.

**Interfaces:** Repository methods `list()`, `save(book)`, `open(id)`, `writePage(id, page, content)`, `writePredicates(id, page, content)`, `writeProgress(id, progress)`, `remove(id)`; asynchronous. Shelf metadata includes ID, title, page count, size, cover, progress, last opened. Source payload is a ZIP Blob or list of named Blob files; no unserializable callbacks.

- [x] Write tests for distinct IDs on equal names/UUIDs with unequal OCR/image bytes, persistence across repository reopen, atomic failed saves, separate page and predicate updates, and deleting a book without resurrecting it via late writes.
- [x] Run targeted Vitest; expected red before implementation.
- [x] Implement indexed stores with versioned schema, transaction-completion semantics and key scoping. Hash OCR and ordered page bytes one at a time with Web Crypto; normalize paths independently of archive/directory origin. Reuse image lookup. Avoid writing unrelated directory files. Use a temporary IndexedDB test implementation if needed; lockfile must track dependency.
- [x] Re-run targeted tests; expected green.

### Task 2: Reader integration

**Files:** Modify `src/components/MokuroReader.tsx`, `src/app/page.tsx`; add co-located pure merge tests/helper as needed.

- [x] Test cache merge: matching saved page overrides stale original, invalid or mismatching bubble is rejected, legacy data is validated before migration, missing predicates in newer entries preserve valid supplements. Test identity-scoped progress and no cache-only auto-analysis when reopening a shelf book.
- [x] Implement save after validated ZIP/directory import, display status, and open saved payload via the existing import path without duplicating it. Reuse existing parsed notes and progress with scoped repository writes; read saved data on reopen. Capture ID/version with every async save. Continue session on quota error without claiming persistence. Preserve directory writes and only use legacy localStorage fallback when applicable; do not store images there.
- [x] Run targeted tests and type check; expected green.

### Task 3: Shelf experience and acceptance

**Files:** Create `src/components/MokuroShelf.tsx` (or focused equivalent); integrate with reader navigation; update README.

- [x] Render responsive cards, resume page, cover, size, recent-first order, explicit confirmed deletion, storage status, and empty/error states. Add a compact return-to-shelf action; keep main reader uncluttered. Remember Mokuro mode on reload when appropriate; do not force auto-opening a book or change the image-analysis workflow.
- [x] Test real spy1 sample ZIP and directory on desktop/mobile browser; reload, resume page, view cached translation and predicate, verify no analysis request. Test second book, duplicate import, confirmed deletion and storage-failure UX, verify source files untouched.
- [x] Run `npm test`, `npm run lint`, `npm run build`, `npm run check:docs`, `git diff --check`; expected no new lint errors/warnings and all tests/build pass. Review the entire change read-only; fix important findings with regression tests, then report limitations and leave changes for user review.

## Acceptance (2026-12-19)

- 327/327 tests; build, docs and lint (7 existing warnings). Chromium desktop 1440×900 and mobile 390×844: spy1 three-page ZIP/folder, cached predicate lookup, mocked note save, refresh/resume, duplicate import, confirmed deletion. Simulated quota failure leaves the session readable, with no false shelf entry. No paid requests.
- Independent review: addressed six findings involving calibration failure, concurrent writes, directory fallback, supplement merge, legacy identity and stale import completion. Old browser-only notes/progress without verified identity are not automatically migrated; physical iOS Safari and whole-volume storage capacity remain untested.
