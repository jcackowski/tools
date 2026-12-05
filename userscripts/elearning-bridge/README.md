# E-Learning Bridge

Lets an agent (Claude in Chrome) read and operate e-learning content that sits inside cross-origin iframes, which browser tools on the top page can't see into. It adds a small Pause / Dry run panel to the player page, settings in the script manager's menu, and notifications when the course needs you.

Built for Go1 courses served by EasyLlama (`*.mygo1.com` → `scorm.go1static.com` → `*.easyllama.com`). Other hosts work after adding their origins to `@match` and `ALLOWED_ORIGINS`.

## Install

Open [elearning-bridge.user.js](https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/elearning-bridge/elearning-bridge.user.js) with [Violentmonkey](https://violentmonkey.github.io/) installed. The script must be allowed to run in frames (the default). It uses `@inject-into page` so the page can reach `window.__elb`.

To drive it with Claude, copy `skill/SKILL.md` to `~/.claude/skills/elearning-course/SKILL.md`.

## Panel

Starts collapsed in the top-right corner, showing only its state (active, paused or dry run). The + / – button shows or hides Pause, Dry run and the settings. To move it, drag the ⠿ grip, click the grip to jump to the next corner, or focus the grip and press the arrow keys (hold Shift to move further). Position and collapsed state are remembered.

## Settings

In the Violentmonkey menu on the player page. Changes apply in every frame without a reload.

| Setting | Default | Does |
|---|---|---|
| Keep playing when tab is hidden | On | The page always sees itself as visible and focused (`document.hidden`, `visibilityState`, `hasFocus()`), and never receives `visibilitychange` or page-level `blur` / `focusout` events. Focus changes between buttons and fields still work. Turning it off restores the real values at once. |
| Auto answer questions | Off | Lets answer choices be clicked when the call also passes `answer: true`. |
| Notifications | On | Desktop notification plus a message in the player page when the course needs you. |

Notifications fire when the bridge pauses (except from the panel), when a gated control needs confirmation, when the course reports completion, and when the agent calls `__elb.notify()`. The same message is not repeated within 30 seconds.

## How it works

A copy runs in every matched frame from `document-start`. The copy in the top page is the hub; it exposes `window.__elb`, which Claude in Chrome's `javascript_tool` can call, and owns the settings menu. Commands travel down the frame tree with `postMessage`, and replies travel back up, each parent adding its iframe's position so element rectangles come back in top-page coordinates. Each frame asks its child frames to announce themselves when it starts, so frames that loaded first aren't missed.

## API

All calls are async and return plain objects.

| Call | Does |
|---|---|
| `__elb.status()` | Paused and dry-run state, settings, whether the shared libraries loaded, and known frames. |
| `__elb.snapshot({ full, textMax })` | Per content frame: headings, visible text, controls (id, role, accessible name, kind, disabled, state, rect), media, question groups (including Yes/No toggle buttons), sniffed SCORM progress, and a fingerprint. `full: true` includes hidden controls. |
| `__elb.act(id, { confirm, answer, timeout })` | Clicks a control, waits for the DOM to change and settle, and retries once with keyboard activation if nothing changed. |
| `__elb.play(id)` / `__elb.waitMedia(id, { timeout })` | Starts a video or audio element / waits for its `ended` event. Reports `playedPct` from the media's played ranges. |
| `__elb.scrollEnd(frameId)` | Scrolls a frame's scroll containers to the bottom, for pages that unlock on scroll. |
| `__elb.waitForChange({ timeout })` | Waits until any frame's content changes. |
| `__elb.waitForControl({ kind, name, timeout })` | Waits until an enabled, uncovered control of that kind (default `advance`) or with a label matching `name` (a regex) appears in a content frame, such as a pause button turning into "Next slide". |
| `__elb.captions({ mediaId, since })` | Per frame: every cue of each media element's caption, subtitle, description and chapter tracks (native and Video.js), and a live log of caption lines and screen-reader announcements in the order they appeared. `since` skips that many live lines. A disabled track is switched to hidden while its cues load, then back to disabled. |
| `__elb.progress()` | SCORM values seen in `postMessage` traffic (`cmi.core.lesson_status` and similar). Experimental. |
| `__elb.notify(title, message)` / `dismiss()` | Sends a notification / closes the in-page message. |
| `__elb.pause(reason)` / `resume()` / `setDryRun(bool)` | Same as the panel buttons. |
| `__elb.log(n)` / `note(text)` / `transcript()` | Action log (last 500 entries, kept for the tab session), free-text notes, and every distinct page's text seen so far. |

## Safety rules

Enforced inside the frame that owns the element, whatever the caller asks:

- **Answer choices** (radios, checkboxes, options, Yes/No toggle buttons, anything in a radiogroup or listbox) return `answer_requires_user` while Auto answer is off, and `answer_requires_flag` unless the call passes `answer: true`.
- **Gated controls** (attest, certify, acknowledge, agree, sign, submit, finish, complete course, exit, confirm, check answer) return `needs_confirmation` unless called with `confirm: true`.
- **Paused**: nothing runs. Three real failures in a row (no effect, stale element, frame not answering) pause automatically.
- **Dry run**: reports what would happen without doing it.
- No cookies, storage, or URL query strings are read or reported. Frame URLs are shown as origin and path, with token-like path segments (16+ characters including a digit) replaced by `[redacted]`.

## Limits

- Clicks are synthetic (`isTrusted: false`). Content that ignores synthetic events needs a real click at the `rect` the bridge reports; when an action has no effect the result includes `coordinateFallback`. The rect ignores CSS transforms on iframes. Close the in-page message first (`dismiss()`): while it is open, real clicks land on it.
- `play()` can be refused by the browser's autoplay policy (`play_blocked`); clicking the player's own play control usually works instead.
- Answer and gated detection rely on roles and button wording. Check the first few pages in dry run.
- Accessible names can include text that is only for screen readers, such as "Incorrect" on an answer button. Confirm results against a screenshot.
