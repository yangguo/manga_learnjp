# Preserve Speech Voice on Page Change Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Status: Complete locally.** The speech fix is implemented and verified; publish this plan together with the corresponding speech change when that change is ready to share.

**Goal:** Keep the selected Microsoft Natural voice when Mokuro page navigation intentionally cancels the previous page's speech.

**Architecture:** Treat each speech attempt as settled once it starts or is explicitly canceled. Ignore `SpeechSynthesisUtterance.onerror` events that arrive after settlement, while continuing to process genuine pre-start errors and remove only the independently identified unavailable option.

**Tech Stack:** React 19, TypeScript, Web Speech API, Vitest, Playwright CLI.

## Global Constraints

- Preserve independent option IDs for duplicate `voiceURI` values.
- A genuine pre-start `voice-unavailable` or `language-unavailable` error still removes only that option.
- An intentional page-change cancellation must not remove or deselect the chosen voice.
- Keep the speech fix isolated from unrelated changes.

---

### Task 1: Gate stale speech errors

**Files:**
- Modify: `src/lib/speech.ts`
- Test: `src/lib/speech.test.ts`
- Modify: `src/components/useSpeech.ts`

**Interfaces:**
- Produces: `shouldProcessSpeechError(attemptSettled: boolean): boolean`
- Consumes: the existing `settled` flag inside `speakWithVoice`

- [x] **Step 1: Write the failing policy test**

Add assertions that a pending attempt processes its error and a settled attempt ignores it.

- [x] **Step 2: Run the focused test and verify RED**

Run: `npm test -- src/lib/speech.test.ts`

Expected: FAIL because `shouldProcessSpeechError` is not exported.

- [x] **Step 3: Implement the minimal policy and apply it at the event boundary**

Export `shouldProcessSpeechError` from `src/lib/speech.ts`. In `SpeechSynthesisUtterance.onerror`, return before updating state or invoking `onFailure` when the attempt is already settled.

- [x] **Step 4: Run the focused test and verify GREEN**

Run: `npm test -- src/lib/speech.test.ts`

Expected: all speech tests pass.

### Task 2: Verify page-change cancellation behavior

**Files:**
- Verify: `src/components/useSpeech.ts`
- Verify: `src/components/MokuroReader.tsx`

**Interfaces:**
- Consumes: Mokuro `goToPage()` calling `cancelSpeech()` before changing the page index.
- Produces: selected voice remains present and selected after a late Edge-style error.

- [x] **Step 1: Run the Edge timing browser regression**

Mock a Natural voice whose silent validation reaches `onstart`, then make `speechSynthesis.cancel()` emit a delayed `voice-unavailable` error. Verify that the option remains listed and selected.

- [x] **Step 2: Run repository verification**

Run: `npm test`, `npm run lint`, `npm run build`, and `git diff --check`.

Expected: tests and build pass, lint has no errors, and the diff contains no whitespace errors.
