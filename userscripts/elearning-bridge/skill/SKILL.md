---
name: elearning-course
description: Work through an interactive e-learning course in the user's browser with Claude in Chrome and the E-Learning Bridge userscript. Use when the user asks to go through, continue, or resume an online training or SCORM course (Go1, EasyLlama, or another LMS player in an iframe).
---

# E-learning course runner

Drives a course through `window.__elb`, exposed by the E-Learning Bridge userscript on the player page. Claude in Chrome's `read_page`, `find` and `javascript_tool` only see the top page; the course lives in cross-origin iframes, so everything goes through the bridge.

## Before starting

1. Select the browser and open or reuse the player tab the user names.
2. `javascript_tool`: `await __elb.status()`. If `__elb` is undefined, the userscript isn't installed or enabled: stop and tell the user. If `frames` is empty, the course hasn't loaded: take a screenshot and ask.
3. Run the first two or three steps with `__elb.setDryRun(true)` and show the user what would happen. Turn dry run off only after they agree.

## Loop

Repeat until the course reports completion or something needs the user:

1. **Read.** `await __elb.snapshot()`. Keep course content in mind for later questions; `__elb.transcript()` returns every page seen. On a page with media, also call `__elb.captions({ mediaId })`: tracks with cues give the full transcript up front. After narration ends, `__elb.captions({ since })` (with the previous `liveTotal`) returns the caption lines and announcements shown since the last call. Record what matters with `__elb.note()`.
2. **Decide**, in this order:
   - Unwatched media (`paused`, `playedPct` < 95, not `endedEvent`): click the player's own play control if there is one, otherwise `__elb.play(id)`. Then `__elb.waitMedia(id, { timeout: 60000 })` in a loop until `reason` is `ended`. A `paused` reason means something stopped it: re-read before acting.
   - Narrated slides (media playing on its own, no advance control yet): `__elb.waitForControl({ kind: 'advance', timeout: 60000 })`. The course swaps its pause button for "Next slide" when narration ends, so a found advance control is the signal to move on; repeat on timeout.
   - Unvisited reveals (tabs, accordions, hotspots, cards; `state` without `expanded: true`, `selected: true` or a visited `classHints`): click each once.
   - Questions (`questions` not empty, or controls of kind `answer`): see below.
   - Advance controls (`kind: advance`) that aren't disabled.
   - Nothing enabled to press: `__elb.scrollEnd(frameId)`, then `__elb.waitForChange()`, then re-read.
3. **Act.** `await __elb.act(id)`. Act on one control per call and only with ids from the latest snapshot.
4. **Verify.** A result is good when `ok` is true and `changed` is true. Compare the next snapshot's `fingerprint` and headings with the previous ones; the same fingerprint after an advance means it didn't advance.

## Questions

The user answers graded questions themselves. For each question group, show the prompt and options and suggest an answer with the course passage it rests on, quoted from the transcript. Then stop and let the user click. The bridge refuses answer clicks (`answer_requires_user`).

## Stop and ask the user when

- A result has `reason: needs_confirmation`. Name the control and what it does (attestation, submit, finish, exit) and wait for a clear yes in chat. Only then call `act(id, { confirm: true })`. Approval covers that one control.
- The bridge is paused (`paused: true`), whether from the panel, after three failures, or for any other reason. The user may be doing something by hand: re-read the snapshot after they resume.
- `no_effect` comes back. Try once with a real click: convert `coordinateFallback` (top-page CSS pixels) to the screenshot's coordinate frame by multiplying by `screenshotWidth / viewport.w`, then click its centre with the `computer` tool. If that also changes nothing, stop.
- The page shows anything unexpected: an error, a login prompt, a modal not part of the course, or a fingerprint that doesn't change across two attempts.

## Never

- Read or print cookies, storage, or full URLs of the player frames (they carry session tokens). Use frame `url` from the bridge, which is origin and path with token-like segments redacted.
- Use fixed sleeps as a progress check. Wait with `act`, `waitMedia` or `waitForChange`, then confirm with a snapshot.
- Click answer choices, or anything gated without the user's yes in chat.

## Log

`__elb.note(text)` records decisions (for example "suggested B for Q3 from lesson 2"). At the end or when stopping, show the last entries of `__elb.log(50)`.
