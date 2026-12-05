# E-Learning Bridge

Lets an agent (Claude in Chrome) read and operate e-learning content that sits inside cross-origin iframes, which browser tools on the top page can't see into. It adds a small Pause / Dry run panel to the player page, settings in the script manager's menu, and notifications when the course needs you.

Built for Go1 courses served by EasyLlama (`*.mygo1.com` → `scorm.go1static.com` → `*.easyllama.com`). Other hosts work after adding their origins to `@match` and `ALLOWED_ORIGINS`.

## Install

Open [elearning-bridge.user.js](https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/elearning-bridge/elearning-bridge.user.js) with [Violentmonkey](https://violentmonkey.github.io/) installed. The script must be allowed to run in frames (the default). It uses `@inject-into page` so the page can reach `window.__elb`.

To drive it with Claude, copy `skill/SKILL.md` to `~/.claude/skills/elearning-course/SKILL.md`.

## Panel

Starts collapsed in the top-right corner, showing only its state (active, autopilot, paused or dry run). The + / – button shows or hides Start autopilot, Pause, Dry run, the current slide with its next step, and the settings. To move it, drag the ⠿ grip, click the grip to jump to the next corner, or focus the grip and press the arrow keys (hold Shift to move further). Position and collapsed state are remembered.

## Settings

In the Violentmonkey menu on the player page. Changes apply in every frame without a reload.

| Setting | Default | Does |
|---|---|---|
| Keep playing when tab is hidden | On | The page always sees itself as visible and focused (`document.hidden`, `visibilityState`, `hasFocus()`), and never receives `visibilitychange` or page-level `blur` / `focusout` events. Focus changes between buttons and fields still work. Turning it off restores the real values at once. |
| Auto answer questions | Off | Lets answer choices be clicked when the call also passes `answer: true`. |
| Notifications | On | Desktop notification plus a message in the player page when the course needs you. |
| Resume autopilot after reload | Off | If the autopilot was running when the page reloaded, start it again. Off: a reload leaves it stopped. |

## Autopilot

**Start autopilot** in the panel, or `__elb.autopilot.start()`, works through routine slides on its own: it presses the course's play button (also when the player has faded it out), waits for narration to end, opens reveal cards and tabs once each (collapsed toggles such as a flip card's "Open details" first, even when the card face covers them), and presses Next. Once the course announces "Slide complete", a usable Next wins over a question the bridge still sees as unanswered, such as options the course moved into a separate "selected" list. It stops when a slide needs an answer, a confirmation (attest, submit, finish), or something it doesn't recognise, and after repeated failures. A stop carries the slide, its question and options, the controls, and passages from earlier slides that match the question.

It never clicks gated controls, and answers only through `__elb.answer()`, which needs Auto answer on. After pressing Next, if the course announces the next slide before showing it, the autopilot waits for the slide to appear rather than pressing Next again.

When a slide shows no slide number yet, the autopilot opens the course's navigation menu once, reads which lesson is marked current, and closes it again. It clicks only the menu's toggle and close controls. After two failed attempts it stops trying for the session.

## Course record

Each course gets a record in the script's storage, so it survives reloads, closed tabs and browser restarts: the chapter outline from the course menu, and per slide, its chapter and lesson, every line of text it showed (slides that reveal content in steps keep all of it), caption-track transcripts, screen-reader announcements, questions and options, the answer chosen (by you or the agent) and the result the course announced. No URLs, cookies or tokens are stored. `__elb.record()` lists it, `__elb.search(text)` finds passages, `__elb.clearRecord()` deletes it.

Notifications fire when the bridge pauses (except from the panel), when a gated control needs confirmation, when the course reports completion, and when the agent calls `__elb.notify()`. The same message is not repeated within 30 seconds. The in-page "Question waiting" and "Confirmation needed" messages close by themselves once the slide no longer needs that, "Autopilot stopped" closes when the autopilot starts again, and "Bridge paused" closes on resume; others stay until dismissed.

## How it works

A copy runs in every matched frame from `document-start`. The copy in the top page is the hub; it exposes `window.__elb`, which Claude in Chrome's `javascript_tool` can call, and owns the settings menu. Commands travel down the frame tree with `postMessage`, and replies travel back up, each parent adding its iframe's position so element rectangles come back in top-page coordinates. Each frame asks its child frames to announce themselves when it starts, so frames that loaded first aren't missed.

## API

All calls are async and return plain objects.

| Call | Does |
|---|---|
| `__elb.status()` | Paused and dry-run state, settings, whether the shared libraries loaded, known frames, autopilot state, and the last event number. |
| `__elb.page()` | The current slide: number, title, text, questions with option ids, controls grouped (advance, media, gated, back, other, plus player and course-chrome names), media state, and `needs`: `answer`, `next`, `wait_media`, `play`, `confirm`, `interact`, `wait` or `no_course`. |
| `__elb.events({ since, wait, types })` | Events after number `since`: `slide`, `needs`, `answered`, `feedback`, `announce`, `media`, `autopilot`, `complete`, `error`. With `wait` (ms, up to 40000) it waits for the next one. |
| `__elb.autopilot.start()` / `stop()` / `status()` / `wait({ timeout })` | Runs the autopilot. `wait` returns when it stops (or at the timeout) with the stop details. |
| `__elb.answer(id)` | Clicks an answer option (Auto answer must be on), returns the choice and the course's feedback (`correct`, `incorrect`, `unknown`), records both, and restarts the autopilot if a question stopped it. |
| `__elb.toc()` | Opens the course menu if needed, returns the chapters, their visible lessons and the current lesson, stores the outline, and closes the menu again (a menu that was already open stays open). |
| `__elb.record({ key, full })` / `search(text)` / `clearRecord()` | The course record: summary, one slide, or everything; passages matching some text; delete. |
| `__elb.snapshot({ full, textMax })` | Per content frame: headings, visible text, controls (id, role, accessible name, kind, disabled, state, rect), media, question groups (including Yes/No toggle buttons), sniffed SCORM progress, and a fingerprint. `full: true` includes hidden controls. |
| `__elb.act(id, { confirm, answer, timeout })` | Clicks a control, waits for the DOM to change and settle, and retries once with keyboard activation if nothing changed. Returns the control as clicked (`target`) and its state afterwards (`after`), since players often reuse a button (Next becomes Pause). |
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

- **Answer choices** (radios, checkboxes, options, Yes/No toggle buttons, anything in a radiogroup or listbox, and on a slide labelled "Quiz" or "Knowledge check", any control that isn't navigation, media or course chrome, such as matching boxes) return `answer_requires_user` while Auto answer is off, and `answer_requires_flag` unless the call passes `answer: true`.
- **Gated controls** (attest, certify, acknowledge, agree, sign, submit, finish, complete course, exit, confirm, check answer) return `needs_confirmation` unless called with `confirm: true`.
- **Paused**: nothing runs. Three real failures in a row (no effect, stale element, frame not answering) pause automatically. A refused click on a control the course has locked (disabled) doesn't count.
- **Dry run**: reports what would happen without doing it.
- No cookies, storage, or URL query strings are read or reported. Frame URLs are shown as origin and path, with token-like path segments (16+ characters including a digit) replaced by `[redacted]`.

## Limits

- Clicks are synthetic (`isTrusted: false`). Content that ignores synthetic events needs a real click at the `rect` the bridge reports; when an action has no effect the result includes `coordinateFallback`. The rect ignores CSS transforms on iframes. Close the in-page message first (`dismiss()`): while it is open, real clicks land on it.
- `play()` can be refused by the browser's autoplay policy (`play_blocked`); clicking the player's own play control usually works instead.
- Answer and gated detection rely on roles and button wording. Check the first few pages in dry run.
- Slide numbers come from "Slide N of M" text or its screen-reader announcement (EasyLlama). Until one appears, a slide is keyed by its menu lesson, or failing that its heading, and the entry is merged once the number shows.
- Accessible names can include text that is only for screen readers, such as "Incorrect" on an answer button. Confirm results against a screenshot.
