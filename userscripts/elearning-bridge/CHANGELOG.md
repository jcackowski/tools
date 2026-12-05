# Changelog

All notable changes to E-Learning Bridge. Versions follow the script's `@version`.

## 0.3.13 — 2026-12-05

- "Bridge paused" closes by itself when the bridge resumes.
- A refused click on a control the course has locked (disabled while it loads or plays feedback) no longer counts toward the three-failure auto-pause.

## 0.3.12 — 2026-12-05

- Every autopilot click re-checks that the autopilot is still running and the bridge isn't paused, so a stop takes effect before the next action.

## 0.3.11 — 2026-12-05

- A "Quiz" label counts only for the current slide: the previous slide's leftover label no longer turns the next slide's reveal tabs into answer options.
- Controls from a finished quiz stay answers, so the autopilot never clicks them as reveals.

## 0.3.10 — 2026-12-05

- "Slide complete" is recognised on slides that show no slide number (after a reload), by the slide's heading.
- Answer controls present at "Slide complete" are remembered as finished, so leftovers can't trigger false question stops.

## 0.3.9 — 2026-12-05

- Questions left on the page from an earlier slide are ignored when deciding what the current slide needs.
- After pressing Next, a missing reply from the course frame counts as success if the slide changed.

## 0.3.8 — 2026-12-05

- "Question waiting" and "Confirmation needed" close by themselves once the slide no longer needs that; "Autopilot stopped" closes when the autopilot restarts.

## 0.3.7 — 2026-12-05

- Flip cards: collapsed toggles (such as "Open details") are opened first, even when the card face covers them; same-named toggles are told apart.
- Once the course announces "Slide complete", a usable Next wins over a question the bridge still sees as unanswered (options moved into a separate "selected" list).
- Course prompts such as "select all of the correct answers and remove any incorrect answers" are no longer recorded as wrong answers.

## 0.3.6 — 2026-12-05

- On slides labelled "Quiz" or "Knowledge check", controls without answer semantics (matching boxes, hotspots) count as answers: the autopilot stops for them and the answer gates apply.
- Multi-click answers keep every choice in the record; `answer()` reports the choice of that call.
- "Correct", "Way to go!", "Good job!" and similar count as positive feedback.

## 0.3.5 — 2026-12-05

- Slide-number announcements are read as soon as they change and tied to the heading that appears next.
- After pressing Next, the autopilot waits for an announced slide to appear instead of pressing Next again.
- The record keeps every line of text a slide shows, for slides that reveal content in steps.
- `act()` returns the control as clicked (`target`) and its state afterwards (`after`).

## 0.3.4 — 2026-12-05

- When a slide shows no number yet, the autopilot opens the course menu once, reads the current chapter and lesson, and closes it again.
- Slides are keyed by menu lesson until the slide number appears; the course outline is stored in the record.
- New `__elb.toc()`.

## 0.3.3 — 2026-12-05

- A slide keeps its key while its heading is briefly hidden (for example while an audio panel is open), so reveal icons are clicked once.

## 0.3.2 — 2026-12-05

- Slide keys stay stable when the slide number is missing: title-based keys, merged into the numbered entry once the number shows.

## 0.3.1 — 2026-12-05

- Slide keys from "Slide N of M" announcements; reveal icons tried once each per slide; answer tracking starts fresh on each slide.

## 0.3.0 — 2026-12-05

- Autopilot: plays media, waits for narration, opens reveals, presses Next, and stops for questions, gated controls and anything it doesn't recognise.
- Slide model (`page()`) with what the slide needs and its choices; numbered events (`events()`).
- Course record in script storage: slide text, transcripts, questions, answers and results; `record()`, `search()`, `clearRecord()`.
- `answer()` through the answer gates, with the course's feedback.
- Setting "Resume autopilot after reload" (off by default).

## 0.2.1 — 2026-12-05

- The panel collapses to a small status pill and can be moved by dragging, clicking or the arrow keys; position and state are remembered.

## 0.2.0 — 2026-12-05

- Keep-active merged in: the page stays visible and focused while the tab is hidden.
- Settings in the script manager's menu (keep active, auto answer, notifications).
- Desktop and in-page notifications when the course needs you.

## 0.1.3 — 2026-12-05

- Fixed media replies that were dropped.
- `waitForControl()` and caption-track capture (`captions()`).

## 0.1.1 — 2026-12-05

- Token-like path segments in frame URLs are redacted.

## 0.1.0 — 2026-12-05

- First version: a bridge across cross-origin course frames with snapshots, clicks with change detection, media control, pause and dry run, answer and confirmation gates, an action log, and the course-runner skill.
