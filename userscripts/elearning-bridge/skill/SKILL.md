---
name: elearning-course
description: Work through an interactive e-learning course in the user's browser with Claude in Chrome and the E-Learning Bridge userscript. Use when the user asks to go through, continue, or resume an online training or SCORM course (Go1, EasyLlama, or another LMS player in an iframe).
---

# E-learning course runner

Drives a course through `window.__elb`, exposed by the E-Learning Bridge userscript on the player page. The course lives in cross-origin iframes that Claude in Chrome's page tools can't see into, so everything goes through the bridge. The bridge does the routine work (autopilot) and keeps the course content and answers in its own storage; Claude only decides what the autopilot hands over.

## Before starting

1. Select the browser and open or reuse the player tab the user names.
2. `javascript_tool`: `__elb.status()`. If `__elb` is undefined, the userscript isn't installed or enabled: stop and tell the user. Note `settings.autoAnswer`.
3. `await __elb.page()`. If `needs.type` is `no_course`, the player hasn't opened: click the LMS page's own Resume or Start button, then check again.

## Run

`javascript_tool` calls time out after 45 seconds, so every wait is capped at about 38 seconds.

1. `__elb.autopilot.start()`.
2. `await __elb.autopilot.wait({ timeout: 38000 })`. While `running` is true, call it again. When it returns with `stop`, handle `stop.reason`:
   - **`answer`**: `stop.question` has the options and their ids, `stop.asks` the question text, `stop.related` matching passages from earlier slides. Need more? `__elb.search('<terms>')` or `__elb.record({ key })`. Then:
     - Auto answer on: `await __elb.answer(optionId)`. It returns `result` (`correct`, `incorrect`, `unknown`) and restarts the autopilot. Tell the user the choice, its basis and the result in one line, then go back to step 2.
     - Several clicks (select all that apply, matching cards): pass `{ resume: false }` on every click but the last. Options can be disabled while feedback narration plays; wait for `needs.type` to leave `wait_media`, then click the next one.
     - `stop.question.kind === 'unrecognized'`: a quiz slide whose controls aren't a standard question (matching boxes, hotspots). The options are the slide's controls; read `stop.text` for the card or prompt they answer, and click them in the order the task asks.
     - Auto answer off: show the question, your suggested answer and its basis, and wait for the user to click. Then `__elb.autopilot.start()`.
   - **`confirm`**: a gated control (attest, submit, finish, exit). Name it and what it does, and wait for a clear yes in chat. Then `__elb.act(stop.needs.id, { confirm: true })` and `__elb.autopilot.start()`. Approval covers that one control.
   - **`unknown`**, **`stuck`**, **`act_failed`**, **`play_failed`**: read `stop.choices`, `stop.text` and `__elb.page()`. Act with `__elb.act(id)` if the next step is clear, then restart. Take a screenshot only if the data doesn't explain it.
   - **`paused`**: the user or three failures paused the bridge. Wait for the user.
   - **`menu_left_open`**: the course menu wouldn't close. Close it (`__elb.act` on its close control, or one real click), then restart.
   - **`complete`** or the last slide done: report, with `__elb.record()`.

Answer from the course's own content (`stop.related`, `search`, `record`), not general knowledge, and say which slide it came from.

## Screenshots

Only when the bridge data can't explain the state: `unknown` or `stuck` stops, a click that returns `no_effect` (call `__elb.dismiss()` first, then click `coordinateFallback` with the `computer` tool, scaled by `screenshotWidth / viewport.w`), or the user reports something the data doesn't show. Judge answer results from `result`, not from button names: those can carry screen-reader-only text such as "Incorrect".

## Never

- Read or print cookies, storage, or full URLs of the player frames. Use the bridge's redacted frame `url`.
- Use fixed sleeps. Wait with `autopilot.wait`, `events({ since, wait })`, `waitForControl` or `waitForChange`.
- Click answer choices while Auto answer is off, or anything gated without the user's yes in chat.
- Delete the record (`clearRecord`) without the user asking.

## Log

`__elb.note(text)` records decisions. At the end or when stopping, show `__elb.record()` (answers and results) and the last entries of `__elb.log(30)`.
