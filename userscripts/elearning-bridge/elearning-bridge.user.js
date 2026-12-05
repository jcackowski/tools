// ==UserScript==
// @name         E-Learning Bridge
// @namespace    github.com/jcackowski/tools
// @version      0.3.13
// @description  Exposes the state of e-learning content inside cross-origin iframes to the top page, so an agent can read it and act on it safely.
// @author       Jay Cackowski
// @homepageURL  https://github.com/jcackowski/tools
// @supportURL   https://github.com/jcackowski/tools/issues
// @license      MIT
// @icon         https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/icon.svg
// @match        https://*.mygo1.com/play/*
// @match        https://scorm.go1static.com/*
// @match        https://*.easyllama.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_addValueChangeListener
// @grant        GM_notification
// @require      https://raw.githubusercontent.com/jcackowski/tools/settings-v1.0.0/userscripts/_shared/settings.js#sha256=6c05627aec6c4d1547713eec68cbd9ef093b7311a3c2a89abc5bc8a1a2e53ecd
// @require      https://raw.githubusercontent.com/jcackowski/tools/notifications-v1.0.0/userscripts/_shared/notifications.js#sha256=b36f0c3f5c345de737fa7d1f6a6151c889c8bb81e43fac3302a194d0eff59029
// @run-at       document-start
// @inject-into  page
// @downloadURL  https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/elearning-bridge/elearning-bridge.user.js
// @updateURL    https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/elearning-bridge/elearning-bridge.user.js
// ==/UserScript==

/*
 * How it works
 * - One copy runs in every matched frame. The copy in the top frame is the
 *   hub: it exposes `window.__elb`, draws a small control panel and owns the
 *   settings menu. Every other copy is a frame agent.
 * - The hub sends commands down the frame tree with postMessage. Each frame
 *   relays them to its own child frames and runs the ones addressed to it.
 * - Replies travel back up one parent at a time. Each parent adds the
 *   position of the child iframe, so rectangles arrive in top-page viewport
 *   coordinates.
 * - Messages are accepted only from ALLOWED_ORIGINS and only in the expected
 *   direction (commands from the parent, replies from a child frame).
 * - Settings (script manager menu, from _shared/settings.js):
 *   - Keep playing when tab is hidden: from document-start, the page sees
 *     document.hidden = false, visibilityState = 'visible' and hasFocus() =
 *     true, and never receives visibilitychange or window-level blur /
 *     focusout events. Checked on every read, so turning it off restores the
 *     browser's real values at once. pagehide and beforeunload are untouched.
 *   - Auto answer questions: answer choices can be clicked, but only when the
 *     call also passes `answer: true`.
 *   - Notifications: desktop alert plus an in-page modal
 *     (_shared/notifications.js) when the course needs the user.
 *   The hub broadcasts every change to the frames, so changes apply without
 *   a reload.
 *   - Resume autopilot after reload: off by default, so a reload leaves the
 *     autopilot stopped.
 * - Each content frame keeps a model of its slide (number, text, questions,
 *   grouped controls, media, and `needs`: what the slide is waiting for) and
 *   pushes events when the slide, its needs or an answer selection change,
 *   plus media and screen-reader announcement events.
 * - The hub numbers the events, keeps a per-course record in script storage
 *   (slide text, transcripts, questions, answers, results) and runs the
 *   autopilot, which handles play / wait / Next itself and stops when a
 *   slide needs an answer, a confirmation, or something it doesn't know.
 * - Safety rules are enforced in the frame that owns the element: answer
 *   choices need the auto-answer setting and `answer: true`, gated controls
 *   (attest, submit, finish, ...) need `confirm: true`, nothing runs while
 *   paused, and dry run only describes what would happen.
 * - Nothing reads cookies, storage of the course frames, or URL query
 *   strings. Frame URLs are reported as origin + path, with token-like path
 *   segments redacted.
 */

(() => {
    'use strict';

    // From _shared/settings.js and _shared/notifications.js (@require).
    // Taken now, before another script on the page can replace the globals.
    const settingsLib = globalThis.jcSettings;
    const notifications = globalThis.jcNotifications;

    const VERSION = '0.3.13';
    const NS = 'elb:v1';
    const ALLOWED_ORIGINS = [
        /^https:\/\/[\w-]+\.mygo1\.com$/,
        /^https:\/\/scorm\.go1static\.com$/,
        /^https:\/\/([\w-]+\.)?easyllama\.com$/,
    ];
    const SETTINGS = {
        keepActive: { label: 'Keep playing when tab is hidden', default: true },
        autoAnswer: { label: 'Auto answer questions', default: false },
        notify: { label: 'Notifications', default: true },
        autoResume: { label: 'Resume autopilot after reload', default: false },
    };
    // Course chrome and media-player controls: listed, never explored.
    const CHROME = /^(open course navigation|course navigation|menu|settings|help|feedback|close|skip to (main )?content)$/i;
    const PLAYER = /\b(pause|rewind|forward|backward|skip|mute|unmute|volume|full ?screen|captions?|subtitles?|playback|seek|picture-in-picture|chapters|descriptions|audio track|progress)\b/i;
    const PLAYER_BOX = '.vjs-control-bar,.vjs-modal-dialog,.vjs-menu,.vjs-text-track-settings';
    const GATED = /\b(attest\w*|certif\w*|acknowledg\w*|i agree|agree|e-?sign\w*|signature|submit\w*|finish\w*|complete (the )?(course|training)|exit|confirm\w*|check( my)? answers?)\b/i;
    const ADVANCE = /^(next|continue|start|begin|resume|proceed|let'?s go)\b|^[→›»>]$/i;
    const BACK = /^(back|previous|prev)\b|^[←‹«<]$/i;
    const STATE_CLASS = /complete|visited|done|viewed|watched|active|current|locked|disabled|correct|incorrect|selected/i;
    const CMI_KEYS = [
        'cmi.core.lesson_status', 'cmi.completion_status', 'cmi.success_status',
        'cmi.progress_measure', 'cmi.core.lesson_location', 'cmi.location',
        'cmi.core.score.raw', 'cmi.score.scaled',
    ];
    const CONTROL_SELECTOR = [
        'button', 'a[href]', 'input:not([type=hidden])', 'select', 'textarea', 'summary',
        '[role=button]', '[role=link]', '[role=tab]', '[role=radio]', '[role=checkbox]',
        '[role=menuitem]', '[role=option]', '[role=switch]', '[role=slider]',
        '[tabindex]:not([tabindex="-1"])', '[onclick]',
    ].join(',');
    const POLICY_REASONS = new Set(['answer_requires_user', 'answer_requires_flag', 'needs_confirmation', 'paused']);
    const ANSWER_ROLES = new Set(['radio', 'checkbox', 'option', 'menuitemradio', 'menuitemcheckbox', 'switch']);

    const IS_TOP = window.top === window;
    const FRAME_ID = Math.random().toString(36).slice(2, 8);
    // Path segments that look like tokens or ids (16+ word characters with a
    // digit) are replaced, since some players carry session tokens in the path.
    const HERE = location.origin + location.pathname.split('/')
        .map((seg) => (/^[\w-]{16,}$/.test(seg) && /\d/.test(seg) ? '[redacted]' : seg)).join('/');
    const okOrigin = (o) => ALLOWED_ORIGINS.some((r) => r.test(o));
    const clip = (s, n = 160) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
    const ready = (fn) => (document.readyState === 'loading'
        ? document.addEventListener('DOMContentLoaded', fn, { once: true })
        : fn());

    // ---------- Settings (every frame) ----------

    const setting = {};
    for (const key of Object.keys(SETTINGS)) {
        try {
            setting[key] = Boolean(GM_getValue(`setting:${key}`, SETTINGS[key].default));
        } catch {
            setting[key] = SETTINGS[key].default;
        }
    }
    try {
        for (const key of Object.keys(SETTINGS)) {
            GM_addValueChangeListener(`setting:${key}`, (name, oldValue, value) => { setting[key] = Boolean(value); });
        }
    } catch { /* hub broadcasts changes as well */ }

    // ---------- Keep playing when hidden (every frame, document-start) ----------

    (function installKeepActive() {
        const proto = Document.prototype;
        const pin = (prop, value) => {
            const d = Object.getOwnPropertyDescriptor(proto, prop);
            if (!d?.get) return;
            try {
                Object.defineProperty(proto, prop, {
                    ...d,
                    get() { return setting.keepActive ? value : d.get.call(this); },
                });
            } catch { /* locked by the browser */ }
        };
        pin('hidden', false);
        pin('webkitHidden', false);
        pin('visibilityState', 'visible');
        pin('webkitVisibilityState', 'visible');
        const nativeHasFocus = proto.hasFocus;
        proto.hasFocus = function hasFocus() { return setting.keepActive || nativeHasFocus.call(this); };
        for (const type of ['visibilitychange', 'webkitvisibilitychange', 'blur', 'focusout']) {
            window.addEventListener(type, (e) => {
                if (!setting.keepActive) return;
                if (type.endsWith('visibilitychange') || e.target === window || e.target === document) e.stopImmediatePropagation();
            }, true);
        }
    })();

    // ---------- DOM inspection (runs in every frame) ----------

    function deepAll(root, sel, out = []) {
        out.push(...root.querySelectorAll(sel));
        for (const el of root.querySelectorAll('*')) {
            if (el.shadowRoot) deepAll(el.shadowRoot, sel, out);
        }
        return out;
    }

    const elIds = new WeakMap();
    const elById = new Map();
    let seq = 0;
    function idOf(el) {
        let n = elIds.get(el);
        if (!n) {
            n = ++seq;
            elIds.set(el, n);
        }
        elById.set(n, new WeakRef(el));
        return `${FRAME_ID}:${n}`;
    }
    function resolve(id) {
        const [fid, n] = String(id).split(':');
        if (fid !== FRAME_ID) return null;
        const el = elById.get(Number(n))?.deref();
        return el && el.isConnected ? el : null;
    }

    function accName(el) {
        const root = el.getRootNode();
        const by = el.getAttribute('aria-labelledby');
        if (by) {
            const t = by.split(/\s+/).map((i) => (root.getElementById?.(i) || document.getElementById(i))?.textContent || '').join(' ');
            if (t.trim()) return clip(t);
        }
        const al = el.getAttribute('aria-label');
        if (al) return clip(al);
        if (el.labels?.length) return clip([...el.labels].map((l) => l.innerText).join(' '));
        const t = (el.innerText || (el.tagName === 'INPUT' ? '' : el.value) || '').trim();
        if (t) return clip(t);
        return clip(el.getAttribute('title') || el.getAttribute('alt') || el.querySelector?.('img[alt]')?.alt
            || el.getAttribute('placeholder') || (el.tagName === 'INPUT' ? el.value : ''));
    }

    function roleOf(el) {
        const r = el.getAttribute('role');
        if (r) return r.split(/\s+/)[0];
        const t = el.tagName.toLowerCase();
        if (t === 'a') return 'link';
        if (t === 'button' || t === 'summary') return 'button';
        if (t === 'select') return 'combobox';
        if (t === 'textarea') return 'textbox';
        if (t === 'video' || t === 'audio') return t;
        if (t === 'input') {
            const ty = (el.type || 'text').toLowerCase();
            return { radio: 'radio', checkbox: 'checkbox', button: 'button', submit: 'button', reset: 'button', image: 'button', range: 'slider' }[ty] || 'textbox';
        }
        return el.hasAttribute('tabindex') ? 'focusable' : 'clickable';
    }

    // `faded`: laid out and clickable but at opacity 0, such as player
    // controls that fade out while media plays. `hiddenBy` says why an
    // element counts as hidden.
    function visibility(el) {
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return { visible: false, hiddenBy: 'size' };
        if (el.closest('[aria-hidden="true"],[inert]')) return { visible: false, hiddenBy: 'aria-hidden' };
        let faded = false;
        if (el.checkVisibility) {
            if (!el.checkVisibility({ visibilityProperty: true })) return { visible: false, hiddenBy: 'css' };
            faded = !el.checkVisibility({ opacityProperty: true });
        } else if (getComputedStyle(el).visibility === 'hidden') {
            return { visible: false, hiddenBy: 'css' };
        }
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const inView = cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight;
        let obscured = false;
        if (inView) {
            const root = el.getRootNode();
            const hit = (root.elementFromPoint ? root : document).elementFromPoint(cx, cy);
            obscured = !!hit && hit !== el && !el.contains(hit) && !hit.contains(el);
        }
        return {
            visible: true, faded, inView, obscured,
            rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
        };
    }

    function isDisabled(el) {
        return !!(el.disabled || el.closest('[aria-disabled="true"],fieldset[disabled]')
            || getComputedStyle(el).pointerEvents === 'none');
    }

    function stateOf(el) {
        const s = {};
        for (const a of ['aria-checked', 'aria-pressed', 'aria-expanded', 'aria-selected', 'aria-current']) {
            const v = el.getAttribute(a);
            if (v !== null) s[a.slice(5)] = v;
        }
        if (el.tagName === 'INPUT' && /radio|checkbox/i.test(el.type)) s.checked = String(el.checked);
        const hints = [...el.classList].filter((c) => STATE_CLASS.test(c));
        if (hints.length) s.classHints = hints.slice(0, 6);
        return s;
    }

    // Toggle buttons used as answer choices: an aria-pressed button with at
    // least one aria-pressed sibling within three ancestor levels.
    function toggleGroupOf(el) {
        if (!el.hasAttribute('aria-pressed')) return null;
        let a = el.parentElement;
        for (let i = 0; a && i < 3; i++, a = a.parentElement) {
            if (a.querySelectorAll('[aria-pressed]').length >= 2) return a;
        }
        return null;
    }

    function kindOf(el, role, name) {
        if (doneAnswers.has(el)) return 'answer';
        if (ANSWER_ROLES.has(role) || toggleGroupOf(el)
            || el.closest('[role=radiogroup],[role=listbox],[role=group][aria-label*="answer" i]')) return 'answer';
        const inPlayer = !!el.closest(PLAYER_BOX);
        if (inPlayer && !/^play\b/i.test(name)) return 'player';
        if (GATED.test(name)) return 'gated';
        if (ADVANCE.test(name)) return 'advance';
        if (BACK.test(name)) return 'back';
        if (/\b(play|replay|watch)\b/i.test(name)) return 'media';
        if (PLAYER.test(name)) return 'player';
        if (CHROME.test(name)) return 'chrome';
        // Quiz widgets without answer semantics (matching cards, drop
        // boxes, hotspots) are still answers on a slide labelled as a quiz.
        if (isQuizSlide()) return 'answer';
        return 'other';
    }

    // EasyLlama labels quiz slides with a "QUIZ" line; the page holds only
    // the current slide. Cached briefly: kindOf runs once per control.
    // The page can still hold the previous slide's quiz: a label counts only
    // if no answer control of a finished slide comes after it.
    const QUIZ_LABEL = /^\s*(quiz|knowledge check)\s*$/i;
    let quizCache = { t: 0, v: false };
    function isQuizSlide() {
        if (Date.now() - quizCache.t > 250) quizCache = { t: Date.now(), v: currentQuizLabel() };
        return quizCache.v;
    }
    function currentQuizLabel() {
        if (!document.body) return false;
        let last = null;
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
            if (QUIZ_LABEL.test(n.nodeValue) && !n.parentElement?.closest(`${LIVE_ANNOUNCE},[data-elb-panel]`)) last = n;
        }
        if (!last) return false;
        return !doneList.some((el) => el.isConnected && (last.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
    }

    function describe(el) {
        const role = roleOf(el);
        const name = accName(el);
        return {
            id: idOf(el), role, name, kind: kindOf(el, role, name),
            disabled: isDisabled(el), state: stateOf(el), ...visibility(el),
        };
    }

    function collectControls(includeHidden) {
        const seen = new Set();
        const out = [];
        for (const el of deepAll(document, CONTROL_SELECTOR)) {
            if (seen.has(el) || el.closest('[data-elb-panel],dialog.jcn-modal')) continue;
            seen.add(el);
            const d = describe(el);
            if (d.visible || includeHidden) out.push(d);
        }
        // Irregular widgets: clickable-looking elements with no semantics.
        let extra = 0;
        for (const el of deepAll(document, 'div,span,li,img,svg,p')) {
            if (extra >= 80) break;
            if (seen.has(el) || el.closest('[data-elb-panel],dialog.jcn-modal') || el.closest(CONTROL_SELECTOR)) continue;
            if (getComputedStyle(el).cursor !== 'pointer') continue;
            if (el.parentElement && getComputedStyle(el.parentElement).cursor === 'pointer') continue;
            const d = describe(el);
            if (!d.visible) continue;
            d.role = 'pointer-only';
            out.push(d);
            extra++;
        }
        return out;
    }

    const endedSeen = new WeakSet();
    document.addEventListener('ended', (e) => endedSeen.add(e.target), true);

    function mediaInfo(m) {
        let covered = 0;
        for (let i = 0; i < m.played.length; i++) covered += m.played.end(i) - m.played.start(i);
        const d = Number.isFinite(m.duration) ? m.duration : null;
        return {
            id: idOf(m), tag: m.tagName.toLowerCase(), paused: m.paused, ended: m.ended,
            endedEvent: endedSeen.has(m), muted: m.muted, t: +m.currentTime.toFixed(1),
            duration: d && +d.toFixed(1), playedPct: d ? Math.round((100 * covered) / d) : null,
            readyState: m.readyState, tracks: tracksOf(m).map(trackSummary), ...visibility(m),
        };
    }

    // ---------- Captions and transcripts ----------

    const CAPTION_KINDS = new Set(['captions', 'subtitles', 'descriptions', 'chapters']);

    function trackSummary(t) {
        return { kind: t.kind, label: clip(t.label, 60), language: t.language, mode: t.mode, cues: t.cues ? t.cues.length : null };
    }

    // Native tracks plus Video.js tracks, which Video.js keeps separately
    // when it emulates text tracks.
    function tracksOf(m) {
        const all = new Set([...(m.textTracks || [])]);
        try {
            const host = m.closest('.video-js');
            const player = host && (host.player || window.videojs?.getPlayer?.(host));
            const list = player?.textTracks?.();
            for (let i = 0; i < (list?.length || 0); i++) all.add(list[i]);
        } catch { /* no Video.js player */ }
        return [...all].filter((t) => CAPTION_KINDS.has(t.kind));
    }

    function waitCues(m, t, timeout) {
        return new Promise((res) => {
            const trackEl = [...m.querySelectorAll('track')].find((e) => e.track === t);
            if (t.cues?.length || trackEl?.readyState >= 2) return res();
            const done = () => {
                clearTimeout(tt);
                trackEl?.removeEventListener('load', done);
                trackEl?.removeEventListener('error', done);
                t.removeEventListener?.('loadeddata', done);
                res();
            };
            trackEl?.addEventListener('load', done);
            trackEl?.addEventListener('error', done);
            t.addEventListener?.('loadeddata', done);
            const tt = setTimeout(done, timeout);
        });
    }

    // Reads every cue of every caption-like track. A disabled track is
    // switched to hidden (loaded, not displayed) while reading, then back.
    async function readCaptions(m, timeout = 4000) {
        const out = [];
        for (const t of tracksOf(m)) {
            const before = t.mode;
            if (before === 'disabled') t.mode = 'hidden';
            await waitCues(m, t, timeout);
            const cues = t.cues
                ? Array.from({ length: t.cues.length }, (_, i) => t.cues[i]).map((c) => ({
                    start: +c.startTime.toFixed(1), end: +c.endTime.toFixed(1),
                    text: clip(String(c.text || '').replace(/<[^>]+>/g, ''), 500),
                }))
                : [];
            if (before === 'disabled') t.mode = 'disabled';
            out.push({ ...trackSummary(t), mode: before, cues });
        }
        return out;
    }

    // Live log of caption lines and screen-reader announcements as they
    // appear, so lines shown between snapshots aren't lost. Live regions
    // inside buttons, dialogs and player control bars hold control labels,
    // not content, and are skipped.
    const LIVE_ANNOUNCE = '[aria-live]:not([aria-live="off"]),[role=status],[role=alert]';
    const LIVE_SELECTOR = `.vjs-text-track-display,[class*="caption" i],[class*="subtitle" i],${LIVE_ANNOUNCE}`;
    const LIVE_SKIP = 'button,[role=button],[role=dialog],dialog,.vjs-control-bar,.vjs-modal-dialog,.vjs-menu,[data-elb-panel]';
    const liveLines = [];
    const liveLast = new WeakMap();
    // Some players show "Slide N of M" only once the slide is complete but
    // announce it when the slide opens, before the new heading renders. The
    // announced number belongs to the first heading that appears after the
    // announcement: a new element, or new text in the old one. That also
    // tells apart consecutive slides with the same heading text.
    let announcedSlide = null;
    let completedSlide = null;
    const doneAnswers = new WeakSet();
    let doneList = [];
    const headingsShown = () => deepAll(document, 'h1,h2,h3,h4,h5,h6,[role=heading]')
        .filter((h) => !h.closest('[data-elb-panel]') && visibility(h).visible && h.innerText.trim());
    const firstHeading = () => headingsShown()[0] || null;
    const lastHeading = () => headingsShown().at(-1) || null;
    let liveTimer;
    function scanLive() {
        for (const el of deepAll(document, LIVE_SELECTOR)) {
            if (el.closest(LIVE_SKIP) || el.parentElement?.closest(LIVE_SELECTOR)) continue;
            const announce = el.matches(LIVE_ANNOUNCE);
            if (!announce && !visibility(el).visible) continue;
            const text = clip(el.innerText || el.textContent, 500);
            if (!text || liveLast.get(el) === text) continue;
            liveLast.set(el, text);
            if (liveLines.at(-1)?.text === text) continue;
            // "Slide complete": the course accepted this slide, including
            // answers the bridge can't see as selected (options moved into
            // another list). Tied to the slide number shown at that moment.
            // Without a slide number on screen (after a reload), the slide is
            // identified by its heading element, the last one on the page.
            if (announce && /^slide complete\b/i.test(text)) {
                const shown = (document.body?.innerText || '').match(/\bSlide (\d+) of \d+\b/i);
                completedSlide = { n: shown ? shown[1] : null, head: lastHeading() };
                // Answer controls on the page now belong to a finished slide,
                // even if the course leaves them on the page afterwards.
                const done = (el) => {
                    if (!el || doneAnswers.has(el)) return;
                    doneAnswers.add(el);
                    doneList.push(el);
                };
                for (const q of collectQuestions()) for (const o of q.options) done(resolve(o.id));
                for (const c of collectControls(false)) if (c.kind === 'answer') done(resolve(c.id));
                doneList = doneList.filter((el) => el.isConnected).slice(-200);
                quizCache.t = 0;
            }
            const sn = announce && text.match(/^Slide (\d+) of (\d+)$/i);
            if (sn) {
                const h = firstHeading();
                announcedSlide = { n: +sn[1], total: +sn[2], staleEl: h, staleText: h ? clip(h.innerText, 200) : '', el: null };
            }
            liveLines.push({ t: new Date().toISOString(), source: announce ? 'announcement' : 'caption', text });
            if (liveLines.length > 1000) liveLines.shift();
            emitEvent('announce', { source: announce ? 'announcement' : 'caption', text });
        }
    }

    function precedingHeading(el) {
        const hs = deepAll(document, 'h1,h2,h3,h4,h5,h6,[role=heading]')
            .filter((h) => h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
        return hs.at(-1)?.innerText || '';
    }

    function collectQuestions() {
        const groups = new Map();
        const add = (key, el) => {
            if (!groups.has(key)) groups.set(key, []);
            if (!groups.get(key).includes(el)) groups.get(key).push(el);
        };
        for (const el of deepAll(document, 'input[type=radio],input[type=checkbox],[role=radio],[role=checkbox],[role=option]')) {
            add(el.closest('fieldset,[role=radiogroup],[role=listbox],[role=group]') || el.form || el.parentElement?.parentElement || el, el);
        }
        for (const el of deepAll(document, '[aria-pressed]')) {
            const box = toggleGroupOf(el);
            if (box && !el.closest('[data-elb-panel],.vjs-control-bar')) add(box, el);
        }
        const out = [];
        for (const [box, els] of groups) {
            const vis = els.filter((e) => visibility(e).visible || visibility(e.closest('label') || e).visible);
            if (!vis.length) continue;
            const prompt = clip(box.querySelector?.('legend')?.innerText || box.getAttribute?.('aria-label')
                || box.previousElementSibling?.innerText || precedingHeading(box), 400);
            out.push({
                prompt,
                options: vis.map((e) => ({ id: idOf(e), name: accName(e), state: stateOf(e) })),
            });
        }
        return out;
    }

    function pageText(max) {
        const headings = deepAll(document, 'h1,h2,h3,h4,h5,h6,[role=heading]')
            .filter((h) => visibility(h).visible).map((h) => clip(h.innerText, 200)).filter(Boolean);
        const text = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
        return { headings: headings.slice(0, 30), text: text.slice(0, max), textLength: text.length };
    }

    function hash(s) {
        let h = 5381;
        for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
        return (h >>> 0).toString(36);
    }

    function fingerprint() {
        const { headings, text } = pageText(600);
        const ctl = collectControls(false).map((c) => `${c.name}|${c.disabled}|${JSON.stringify(c.state)}`).join(';');
        const med = [...document.querySelectorAll('video,audio')].map((m) => `${m.paused}|${m.ended}`).join(';');
        return hash(headings.join('|') + text + ctl + med);
    }

    let lastMutation = Date.now();

    function frameSnapshot({ full = false, textMax = 3000 } = {}) {
        return {
            frameId: FRAME_ID, url: HERE, isTop: IS_TOP, title: clip(document.title, 120),
            fingerprint: fingerprint(), ...pageText(textMax),
            controls: collectControls(full),
            media: [...deepAll(document, 'video,audio')].map(mediaInfo),
            questions: collectQuestions(),
            progress: { ...cmi },
            msSinceMutation: Date.now() - lastMutation,
        };
    }

    // Resolves when the frame's fingerprint differs from `before` and the DOM
    // has been quiet for `quiet` ms, or with `false` at `timeout`.
    function waitChange(before, timeout = 8000, quiet = 400) {
        return new Promise((res) => {
            let done = false;
            let qt;
            const finish = (changed) => {
                if (done) return;
                done = true;
                mo.disconnect();
                clearTimeout(qt);
                clearTimeout(tt);
                res(changed);
            };
            const check = () => {
                clearTimeout(qt);
                qt = setTimeout(() => { if (fingerprint() !== before) finish(true); }, quiet);
            };
            const mo = new MutationObserver(check);
            mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
            const tt = setTimeout(() => finish(fingerprint() !== before), timeout);
            check();
        });
    }

    function findControl(kind, nameRe) {
        return collectControls(false).find((c) => !c.disabled && !c.obscured && !c.faded
            && (!kind || c.kind === kind) && (!nameRe || nameRe.test(c.name))) || null;
    }

    // Resolves with the first enabled, unobscured control matching `kind`
    // and/or `name` (a case-insensitive regex source), checked after each
    // burst of DOM mutations, or with null at `timeout`.
    function waitControl({ kind, name, timeout = 30000 } = {}) {
        const re = name ? new RegExp(name, 'i') : null;
        return new Promise((res) => {
            let done = false;
            let qt;
            const finish = (hit) => {
                if (done) return;
                done = true;
                mo.disconnect();
                clearTimeout(qt);
                clearTimeout(tt);
                res(hit);
            };
            const check = () => {
                clearTimeout(qt);
                qt = setTimeout(() => {
                    const hit = findControl(kind, re);
                    if (hit) finish(hit);
                }, 150);
            };
            const mo = new MutationObserver(check);
            mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
            const tt = setTimeout(() => finish(findControl(kind, re)), timeout);
            check();
        });
    }

    // ---------- Slide model and pushed events (content frames) ----------

    // Some players put the answer's result in the button's accessible name
    // ("Incorrect Yes"); the choice itself is the rest.
    const cleanName = (n) => String(n || '').replace(/^(correct|incorrect)\b[\s:,.-]*(?=\S)/i, '');
    const isSelected = (o) => ['pressed', 'checked', 'selected'].some((k) => o.state?.[k] === 'true');
    const brief = (c) => ({
        id: c.id, name: c.name,
        ...(c.disabled ? { disabled: true } : {}), ...(c.faded ? { faded: true } : {}),
        ...(c.obscured ? { obscured: true } : {}), ...(Object.keys(c.state).length ? { state: c.state } : {}),
    });
    const EXPLORE_ROLES = new Set(['button', 'tab', 'clickable', 'focusable', 'pointer-only', 'menuitem', 'switch']);

    // What the slide is waiting for, in priority order.
    function needsOf({ questions, controls, media, complete }) {
        const usable = (c) => c.visible && !c.faded && !c.obscured && !c.disabled;
        const next = controls.find((c) => c.kind === 'advance' && usable(c));
        const open = questions.find((q) => !q.answered);
        if (open && !(complete && next)) return { type: 'answer', options: open.options.map((o) => o.id) };
        if (next) return { type: 'next', id: next.id, name: next.name };
        const playing = media.find((m) => m.state === 'playing');
        if (playing) return { type: 'wait_media', mediaId: playing.id, remaining: playing.remaining };
        const idle = media.find((m) => m.state === 'paused' && (m.playedPct ?? 0) < 95);
        if (idle) {
            // Play controls in order: visible, faded out by the player, any.
            // The caller tries each once per slide, then the media element.
            const plays = controls.filter((c) => c.kind === 'media' && /^play\b/i.test(c.name) && !c.disabled);
            const ordered = [...plays.filter(usable), ...plays.filter((c) => c.visible && !usable(c)), ...plays.filter((c) => !c.visible)];
            return { type: 'play', mediaId: idle.id, candidates: ordered.slice(0, 8).map((c) => ({ id: c.id, name: c.name })) };
        }
        const gated = controls.find((c) => c.kind === 'gated' && c.visible && !c.disabled);
        if (gated) return { type: 'confirm', id: gated.id, name: gated.name };
        // Reveals: plain controls, plus expandable media icons such as
        // "Play the audio: <topic>" that open a panel.
        // Collapsed toggles (flip cards' "Open details") come first, even when
        // the card face covers them: a synthetic click still reaches them,
        // while clicking the face often does nothing.
        const revealable = (c) => EXPLORE_ROLES.has(c.role) && (c.kind === 'other' || (c.kind === 'media' && 'expanded' in c.state));
        const collapsed = controls.filter((c) => c.visible && !c.disabled && c.state.expanded === 'false' && revealable(c));
        const rest = controls.filter((c) => usable(c) && revealable(c) && !collapsed.includes(c));
        const picked = [...collapsed, ...rest].slice(0, 12);
        // The autopilot remembers tried controls by name; controls sharing a
        // name are told apart by their id.
        const counts = picked.reduce((a, c) => a.set(c.name, (a.get(c.name) || 0) + 1), new Map());
        const explore = picked.map((c) => ({ ...brief(c), ...(counts.get(c.name) > 1 ? { tryKey: `${c.name}#${c.id}` } : {}) }));
        if (explore.length) return { type: 'interact', candidates: explore };
        return { type: 'wait' };
    }

    function slideLabelNodes() {
        const out = [];
        if (!document.body) return out;
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
            if (!/^\s*Slide \d+ of \d+\s*$/i.test(n.nodeValue)) continue;
            if (n.parentElement?.closest(`${LIVE_ANNOUNCE},[data-elb-panel]`)) continue;
            out.push(n);
        }
        return out;
    }

    function frameModel({ textMax = 1500 } = {}) {
        const pt = pageText(textMax);
        const full = (document.body?.innerText || '');
        const title = pt.headings[0] || '';
        // Slide number: shown in the text, or announced for this slide.
        const sm = full.match(/\bSlide (\d+) of (\d+)\b/i);
        const headEl = firstHeading();
        if (announcedSlide && !announcedSlide.el && headEl
            && (headEl !== announcedSlide.staleEl || clip(headEl.innerText, 200) !== announcedSlide.staleText)) {
            announcedSlide.el = headEl;
        }
        const ann = announcedSlide?.el && announcedSlide.el === headEl ? announcedSlide : null;
        const m = sm ? [sm[0], sm[1], sm[2]] : ann && ['', String(ann.n), String(ann.total)];
        const lesson = tocPos && title && tocPos.title === title ? { chapter: tocPos.chapter, name: tocPos.name, index: tocPos.index } : null;
        const controls = collectControls(true);
        const media = [...deepAll(document, 'video,audio')].map(mediaInfo).filter((x) => x.duration > 0).map((x) => ({
            id: x.id, tag: x.tag, state: x.ended ? 'ended' : x.paused ? 'paused' : 'playing',
            t: x.t, duration: x.duration, remaining: +Math.max(0, x.duration - x.t).toFixed(1), playedPct: x.playedPct,
            captionTracks: x.tracks.length,
        }));
        // Players that keep earlier slides on the page (EasyLlama, briefly)
        // leave their questions behind. A control belongs to an earlier slide
        // when the current slide's heading (the last one on the page) comes
        // after it, or a "Slide N of M" label closing a finished slide does.
        // Live regions repeat the label text and don't count. Answer controls
        // dropped here are still answers, so the autopilot never clicks them.
        const labels = slideLabelNodes();
        const lastHead = lastHeading();
        const earlier = (id) => {
            const el = resolve(id);
            if (!el) return false;
            if (doneAnswers.has(el)) return true;
            if (lastHead && !lastHead.contains(el) && (el.compareDocumentPosition(lastHead) & Node.DOCUMENT_POSITION_FOLLOWING)) return true;
            return labels.some((n) => el.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
        };
        const groups = collectQuestions();
        const questions = groups.filter((q) => !q.options.every((o) => earlier(o.id))).map((q) => {
            const options = q.options.map((o) => ({ id: o.id, name: cleanName(o.name), selected: isSelected(o) }));
            return { prompt: q.prompt, options, answered: options.some((o) => o.selected) };
        });
        const finished = (c) => earlier(c.id);
        // Quiz controls that aren't a recognised question group: one
        // question, answered once the slide offers Next. The bridge can't
        // tell which options were chosen, so the agent decides each click.
        const grouped = new Set(groups.flatMap((q) => q.options.map((o) => o.id)));
        const loose = controls.filter((c) => c.kind === 'answer' && c.visible && !grouped.has(c.id) && !finished(c));
        if (loose.length) {
            const canAdvance = controls.some((c) => c.kind === 'advance' && c.visible && !c.faded && !c.obscured && !c.disabled);
            questions.push({
                prompt: clip(pt.headings.join(' / '), 400), kind: 'unrecognized',
                options: loose.slice(0, 20).map((c) => ({ id: c.id, name: cleanName(c.name), selected: false, disabled: c.disabled })),
                answered: canAdvance,
            });
        }
        // Sentences that ask something; often the real question when the
        // group's own label is generic ("Choose the correct answer").
        const asks = [...new Set(full.split(/\n+/).map((l) => l.trim()).filter((l) => /\?$/.test(l) && l.length > 8))].slice(0, 3);
        const shown = controls.filter((c) => c.visible);
        const group = (k) => shown.filter((c) => c.kind === k).map(brief);
        // Without a number the title is the key: page text includes live
        // captions and changes while a slide plays.
        return {
            frameId: FRAME_ID, url: HERE,
            slide: m ? { n: +m[1], total: +m[2] } : null,
            // Without a number: the menu's current lesson, read while this
            // title was on screen, then the title. A heading can disappear
            // while a panel or overlay is open; an empty title keeps the
            // current key instead of starting a slide.
            key: m ? `slide-${m[1]}`
                : lesson ? `lesson-${hash(`${lesson.chapter.n}|${lesson.name}`)}`
                    : title ? `title-${hash(title)}` : watchState.key || 'untitled',
            keyFrom: sm ? 'text' : ann ? 'announcement' : lesson ? 'menu' : title ? 'title' : 'kept',
            lesson,
            title, headings: pt.headings, text: pt.text, asks,
            needs: needsOf({
                questions, controls, media,
                complete: !!completedSlide && (m
                    ? completedSlide.n === m[1]
                    : !completedSlide.n && !!completedSlide.head?.isConnected && completedSlide.head === lastHead),
            }),
            questions,
            choices: {
                advance: group('advance'), media: group('media'), gated: group('gated'), back: group('back'),
                other: group('other'),
                player: [...new Set(shown.filter((c) => c.kind === 'player').map((c) => c.name))],
                chrome: [...new Set(shown.filter((c) => c.kind === 'chrome').map((c) => c.name))],
            },
            media,
            hasContent: !!(m || media.length || shown.some((c) => !['chrome', 'player'].includes(c.kind))),
        };
    }

    function emitEvent(event, data = {}) {
        sendUp({ ns: NS, dir: 'up', reqId: 'event', frameId: FRAME_ID, payload: { event, ...data }, offset: { x: 0, y: 0 } });
    }

    // Recomputes the model at most every 500 ms after DOM changes and pushes
    // what changed: slide, what the slide needs, and answer selections.
    const watchState = { timer: null, last: 0, key: null, needs: null, picks: '' };
    function scheduleWatch() {
        if (watchState.timer) return;
        watchState.timer = setTimeout(runWatch, Math.max(150, 500 - (Date.now() - watchState.last)));
    }
    function runWatch() {
        watchState.timer = null;
        watchState.last = Date.now();
        let m;
        try {
            m = frameModel({ textMax: 0 });
        } catch (err) {
            emitEvent('error', { where: 'watch', error: clip(err?.message || err, 200) });
            return;
        }
        // Nothing to report until the slide has a number or a title.
        if (!m.hasContent || m.key === 'untitled') return;
        const picks = m.questions.map((q) => q.options.filter((o) => o.selected).map((o) => o.name).join(', ')).join(' | ');
        if (m.key !== watchState.key) {
            watchState.key = m.key;
            // Selections already on screen when a slide opens (such as the
            // previous slide's, mid-transition) are not new answers.
            watchState.picks = picks;
            emitEvent('slide', { key: m.key, keyFrom: m.keyFrom, slide: m.slide, title: m.title, lesson: m.lesson });
        }
        const needsSig = `${m.key}|${m.needs.type}|${m.needs.id || ''}`;
        if (needsSig !== watchState.needs) {
            watchState.needs = needsSig;
            emitEvent('needs', { key: m.key, keyFrom: m.keyFrom, title: m.title, slide: m.slide, needs: m.needs });
        }
        if (picks !== watchState.picks) {
            watchState.picks = picks;
            const q = m.questions.find((x) => x.answered);
            if (q) {
                emitEvent('answered', {
                    key: m.key, prompt: m.asks[0] || q.prompt,
                    choice: q.options.filter((o) => o.selected).map((o) => o.name).join(', '),
                    options: q.options.map((o) => o.name),
                });
            }
        }
    }

    // ---------- Table of contents (content frames) ----------
    // Some players mark the current lesson (aria-current) in a menu that is
    // only in the page while open. readToc opens it, reads the outline and
    // the current lesson, and closes it again. It clicks only the menu's
    // toggle and close controls, never a lesson link.

    const NAV_NAME = /course navigation|table of contents|course outline|course menu|^menu$/i;
    let tocMethod = null;
    let tocPos = null;

    const tocCurrent = () => deepAll(document, '[aria-current="page"],[aria-current="step"],[aria-current="true"],[aria-current="location"]')
        .find((e) => !e.closest('[data-elb-panel]') && visibility(e).visible) || null;

    async function waitFor(fn, timeout) {
        const t0 = Date.now();
        while (Date.now() - t0 < timeout) {
            const v = fn();
            if (v) return v;
            await new Promise((r) => setTimeout(r, 100));
        }
        return fn();
    }

    function pressKey(el, key) {
        const o = { key, code: key === 'Escape' ? 'Escape' : 'Enter', bubbles: true, cancelable: true, composed: true };
        el.dispatchEvent(new KeyboardEvent('keydown', o));
        el.dispatchEvent(new KeyboardEvent('keyup', o));
    }

    function activate(el, method) {
        if (method === 'click') el.click();
        else if (method === 'keyboard') {
            el.focus({ preventScroll: true });
            pressKey(el, 'Enter');
        } else syntheticClick(el);
    }

    // The menu container: the nearest ancestor of the current item that also
    // holds a close control, or failing that, several links.
    function tocBox(cur) {
        let box = cur;
        for (let a = cur.parentElement; a && a !== document.body; a = a.parentElement) {
            box = a;
            const hasClose = [...a.querySelectorAll('button,[role=button]')].some((b) => /^close\b/i.test(accName(b)));
            if (hasClose) return a;
        }
        return box;
    }

    function readOutline(cur) {
        const box = tocBox(cur);
        const items = [...box.querySelectorAll('a[href],[role=link],[aria-expanded],[aria-current]')]
            .filter((e, i, a) => a.indexOf(e) === i && visibility(e).visible && !/^close\b/i.test(accName(e)));
        const chapters = [];
        let current = null;
        for (const el of items) {
            const name = accName(el);
            const isLink = el.matches('a[href],[role=link],[aria-current]');
            const ch = !isLink && el.hasAttribute('aria-expanded') ? name.match(/^(\d+)\s+(.+)$/) : null;
            if (ch) {
                chapters.push({ n: +ch[1], name: clip(ch[2], 120), lessons: [] });
                continue;
            }
            // Lessons are links; other expandable controls are not lessons.
            if (!isLink || NAV_NAME.test(name)) continue;
            if (!chapters.length) chapters.push({ n: null, name: '', lessons: [] });
            const chapter = chapters.at(-1);
            chapter.lessons.push(clip(name, 120));
            if (el === cur || el.contains(cur)) current = { chapter: { n: chapter.n, name: chapter.name }, name: clip(name, 120), index: chapter.lessons.length };
        }
        return { chapters, current };
    }

    async function closeToc(cur, navEl) {
        const box = tocBox(cur);
        const close = [...box.querySelectorAll('button,[role=button]')].find((b) => /^close\b/i.test(accName(b)));
        if (close) {
            syntheticClick(close);
            if (await waitFor(() => !tocCurrent(), 1500)) return true;
        }
        pressKey(document.activeElement || document.body, 'Escape');
        if (await waitFor(() => !tocCurrent(), 1000)) return true;
        if (navEl) {
            activate(navEl, tocMethod || 'click');
            if (await waitFor(() => !tocCurrent(), 1000)) return true;
        }
        return false;
    }

    async function readToc() {
        const title = pageText(0).headings[0] || '';
        let cur = tocCurrent();
        const wasOpen = !!cur;
        let navEl = null;
        let method = 'already-open';
        if (!cur) {
            const nav = collectControls(false).find((c) => c.kind === 'chrome' && NAV_NAME.test(c.name) && !c.disabled);
            navEl = nav && resolve(nav.id);
            if (!navEl) return { ok: false, reason: 'no_menu' };
            for (const m of tocMethod ? [tocMethod] : ['click', 'keyboard', 'pointer']) {
                activate(navEl, m);
                cur = await waitFor(tocCurrent, 1500);
                if (cur) {
                    method = m;
                    tocMethod = m;
                    break;
                }
            }
            if (!cur) return { ok: false, reason: 'menu_did_not_open' };
        }
        const outline = readOutline(cur);
        const closed = wasOpen ? 'left open' : await closeToc(cur, navEl);
        if (outline.current) tocPos = { ...outline.current, title };
        scheduleWatch();
        return { ok: !!outline.current, reason: outline.current ? undefined : 'no_current_item', method, closed, current: outline.current, chapters: outline.chapters };
    }

    function waitMediaEnd(m, timeout) {
        return new Promise((res) => {
            if (m.ended) return res('ended');
            const stop = (why) => {
                m.removeEventListener('ended', onEnd);
                m.removeEventListener('pause', onPause);
                clearTimeout(tt);
                res(why);
            };
            const onEnd = () => stop('ended');
            const onPause = () => { if (!m.ended) stop('paused'); };
            m.addEventListener('ended', onEnd);
            m.addEventListener('pause', onPause);
            const tt = setTimeout(() => stop('timeout'), timeout);
        });
    }

    function syntheticClick(el) {
        const r = el.getBoundingClientRect();
        const opts = { bubbles: true, cancelable: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
        el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerType: 'mouse', isPrimary: true }));
        el.dispatchEvent(new MouseEvent('mousedown', opts));
        el.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerType: 'mouse', isPrimary: true }));
        el.dispatchEvent(new MouseEvent('mouseup', opts));
        el.click();
    }

    function keyboardActivate(el) {
        el.focus({ preventScroll: true });
        for (const key of ['Enter', ' ']) {
            const o = { key, code: key === ' ' ? 'Space' : 'Enter', bubbles: true, cancelable: true, composed: true };
            el.dispatchEvent(new KeyboardEvent('keydown', o));
            el.dispatchEvent(new KeyboardEvent('keyup', o));
        }
    }

    function scrollToEnd() {
        const scrollers = deepAll(document, '*').filter((e) => e.scrollHeight > e.clientHeight + 20
            && /(auto|scroll)/.test(getComputedStyle(e).overflowY));
        const se = document.scrollingElement;
        if (se) se.scrollTop = se.scrollHeight;
        for (const s of scrollers) s.scrollTop = s.scrollHeight;
        return scrollers.length + (se ? 1 : 0);
    }

    async function frameAct({ id, action = 'click', method = 'pointer', confirm = false, answer = false, dryRun = false, paused = false, timeout = 8000 }) {
        if (paused) return { ok: false, reason: 'paused' };
        if (action === 'scrollEnd') {
            if (dryRun) return { ok: true, dryRun: true, would: 'scrollEnd' };
            const before = fingerprint();
            const n = scrollToEnd();
            return { ok: true, scrolled: n, changed: await waitChange(before, Math.min(timeout, 3000)) };
        }
        const el = resolve(id);
        if (!el) return { ok: false, reason: 'stale_element' };
        const target = el.matches('video,audio') ? mediaInfo(el) : describe(el);
        if (action === 'click' && target.kind === 'answer') {
            if (!setting.autoAnswer) return { ok: false, reason: 'answer_requires_user', target };
            if (!answer) return { ok: false, reason: 'answer_requires_flag', target };
        }
        if (target.kind === 'gated' && !confirm) return { ok: false, reason: 'needs_confirmation', target };
        if (action === 'click' && target.disabled) return { ok: false, reason: 'disabled', target };
        if (dryRun) return { ok: true, dryRun: true, would: action, method, target };

        // Report the state the action is taken in before changing it.
        if (!IS_TOP) {
            clearTimeout(watchState.timer);
            runWatch();
        }
        el.scrollIntoView({ block: 'center', inline: 'center' });
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const before = fingerprint();

        if (action === 'play') {
            if (!el.matches('video,audio')) return { ok: false, reason: 'not_media', target };
            try {
                await el.play();
            } catch (err) {
                return { ok: false, reason: 'play_blocked', error: String(err?.name || err), target: mediaInfo(el) };
            }
            return { ok: true, media: mediaInfo(el) };
        }
        if (action === 'waitMedia') {
            if (!el.matches('video,audio')) return { ok: false, reason: 'not_media', target };
            const why = await waitMediaEnd(el, timeout);
            return { ok: why === 'ended', reason: why, media: mediaInfo(el) };
        }
        if (action === 'focus') {
            el.focus();
            return { ok: true, target: describe(el) };
        }
        if (action !== 'click') return { ok: false, reason: 'unknown_action' };

        if (method === 'keyboard') keyboardActivate(el);
        else syntheticClick(el);
        const changed = await waitChange(before, timeout);
        // `target` is the control as clicked; players often reuse the element
        // (Next becomes Pause on the next slide), so its new state is `after`.
        return { ok: true, changed, method, target, after: el.isConnected ? describe(el) : null };
    }

    // ---------- SCORM progress sniffing (experimental) ----------

    const cmi = {};
    window.addEventListener('message', (e) => {
        if (!okOrigin(e.origin) || e.data?.ns === NS) return;
        let s;
        try {
            s = typeof e.data === 'string' ? e.data : JSON.stringify(e.data);
        } catch {
            return;
        }
        if (!s || s.length > 50000 || !s.includes('cmi.')) return;
        for (const k of CMI_KEYS) {
            const m = s.match(new RegExp(`${k.replace(/\./g, '\\.')}["'\\s,:=]+["']?([\\w.\\- ]{1,40})`));
            if (!m) continue;
            const value = m[1].trim();
            const wasComplete = /^(completed|passed)$/i.test(cmi[k] || '');
            cmi[k] = value;
            if (/status$/.test(k) && /^(completed|passed)$/i.test(value) && !wasComplete) {
                sendUp({ ns: NS, dir: 'up', reqId: 'event', frameId: FRAME_ID, payload: { event: 'complete', key: k, value }, offset: { x: 0, y: 0 } });
            }
        }
    });

    // ---------- Messaging ----------

    function relayDown(msg) {
        for (let i = 0; i < window.frames.length; i++) {
            try {
                window.frames[i].postMessage(msg, '*');
            } catch { /* frame gone */ }
        }
    }

    function sendUp(msg) {
        if (IS_TOP) hubReceive(msg, { x: 0, y: 0 });
        else window.parent.postMessage(msg, '*');
    }

    async function handleCommand(msg) {
        const { cmd, args = {}, reqId } = msg;
        let payload;
        try {
            if (cmd === 'ping') payload = { url: HERE };
            else if (cmd === 'snapshot') payload = frameSnapshot(args);
            else if (cmd === 'model') payload = { isTop: IS_TOP, ...frameModel(args) };
            else if (cmd === 'toc') payload = IS_TOP ? { ok: false, reason: 'top_frame' } : await readToc();
            else if (cmd === 'act') payload = await frameAct(args);
            else if (cmd === 'waitChange') payload = { changed: await waitChange(args.before ?? fingerprint(), args.timeout) };
            else if (cmd === 'captions') {
                const media = args.mediaId ? [resolve(args.mediaId)].filter(Boolean) : deepAll(document, 'video,audio');
                const tracks = [];
                for (const m of media) tracks.push({ mediaId: idOf(m), tag: m.tagName.toLowerCase(), tracks: await readCaptions(m) });
                payload = { url: HERE, tracks, live: liveLines.slice(args.since || 0), liveTotal: liveLines.length };
            } else if (cmd === 'waitControl') {
                const control = IS_TOP ? null : await waitControl(args);
                payload = { found: !!control, control };
            } else if (cmd === 'setting') {
                if (args.key in SETTINGS) setting[args.key] = Boolean(args.value);
                payload = { ok: true, settings: { ...setting } };
            } else payload = { ok: false, reason: 'unknown_command' };
        } catch (err) {
            payload = { ok: false, reason: 'exception', error: String(err?.message || err) };
        }
        sendUp({ ns: NS, dir: 'up', reqId, frameId: FRAME_ID, payload, offset: { x: 0, y: 0 } });
    }

    function childIframeFor(source) {
        return deepAll(document, 'iframe,frame').find((f) => {
            try {
                return f.contentWindow === source;
            } catch {
                return false;
            }
        });
    }

    window.addEventListener('message', (e) => {
        const d = e.data;
        if (!d || d.ns !== NS || !okOrigin(e.origin)) return;
        if (d.dir === 'down' && !IS_TOP && e.source === window.parent) {
            relayDown(d);
            if (d.target === '*' || d.target === FRAME_ID) handleCommand(d);
        } else if (d.dir === 'up') {
            const f = childIframeFor(e.source);
            if (!f) return;
            const r = f.getBoundingClientRect();
            const offset = { x: d.offset.x + r.left + f.clientLeft, y: d.offset.y + r.top + f.clientTop };
            if (IS_TOP) hubReceive(d, offset);
            else window.parent.postMessage({ ...d, offset }, '*');
        }
    });

    ready(() => {
        new MutationObserver(() => { lastMutation = Date.now(); })
            .observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
        if (!IS_TOP) {
            // Announcements are read as soon as they change, so a slide number
            // is tied to the heading on screen at that moment and short-lived
            // lines aren't overwritten first. Other caption changes are read
            // at most every 100 ms; the timer isn't reset, so steady DOM
            // churn can't hold scanning off.
            new MutationObserver((records) => {
                const inAnnounce = records.some((r) => {
                    const n = r.target.nodeType === 1 ? r.target : r.target.parentElement;
                    return n?.closest?.(LIVE_ANNOUNCE);
                });
                if (inAnnounce) {
                    clearTimeout(liveTimer);
                    liveTimer = null;
                    scanLive();
                } else if (!liveTimer) {
                    liveTimer = setTimeout(() => {
                        liveTimer = null;
                        scanLive();
                    }, 100);
                }
            }).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
            scanLive();
            new MutationObserver(scheduleWatch)
                .observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
            for (const type of ['play', 'pause', 'ended']) {
                document.addEventListener(type, (e) => {
                    const el = e.target;
                    if (!el.matches?.('video,audio') || !(el.duration > 0)) return;
                    emitEvent('media', { state: type === 'play' ? 'playing' : type, id: idOf(el), tag: el.tagName.toLowerCase(), t: +el.currentTime.toFixed(1), duration: +el.duration.toFixed(1) });
                    scheduleWatch();
                }, true);
            }
            scheduleWatch();
        }
    });

    // Child frames can load before this copy starts listening, and their
    // hello is then lost. Asking them to announce again covers that order;
    // frames that load later announce themselves.
    relayDown({ ns: NS, dir: 'down', reqId: 'hello', cmd: 'ping', target: '*' });

    if (!IS_TOP) {
        sendUp({ ns: NS, dir: 'up', reqId: 'hello', frameId: FRAME_ID, payload: { url: HERE }, offset: { x: 0, y: 0 } });
        return;
    }

    // ---------- Hub (top frame only) ----------

    const store = {
        get(k, d) {
            try {
                return JSON.parse(sessionStorage.getItem(`elb:${k}`)) ?? d;
            } catch {
                return d;
            }
        },
        set(k, v) {
            try {
                sessionStorage.setItem(`elb:${k}`, JSON.stringify(v));
            } catch { /* storage full or blocked */ }
        },
    };

    const state = {
        paused: store.get('paused', false),
        pauseReason: store.get('pauseReason', ''),
        dryRun: store.get('dryRun', false),
        failures: 0,
    };
    const logEntries = store.get('log', []);
    const frames = new Map();
    const pending = new Map();
    const transcript = new Map();

    function log(type, msg, data) {
        const entry = { t: new Date().toISOString(), type, msg, ...(data ? { data } : {}) };
        logEntries.push(entry);
        if (logEntries.length > 500) logEntries.splice(0, logEntries.length - 500);
        store.set('log', logEntries);
        renderPanel(entry);
        return entry;
    }

    // ---------- Settings menu and notifications ----------

    function onSettingChange(key, value) {
        setting[key] = Boolean(value);
        log('setting', `${SETTINGS[key].label}: ${value ? 'on' : 'off'}`);
        request('setting', { key, value: Boolean(value) });
    }
    if (settingsLib) {
        const lib = settingsLib.create(SETTINGS, { onChange: onSettingChange });
        for (const key of Object.keys(SETTINGS)) setting[key] = lib.get(key);
    }

    let modal;
    const lastNotice = new Map();
    function notify(kind, title, message) {
        log('notify', `${title}: ${clip(message, 120)}`);
        if (!setting.notify) return { shown: false, reason: 'notifications off' };
        const key = `${kind}|${title}|${message}`;
        if (Date.now() - (lastNotice.get(key) || 0) < 30000) return { shown: false, reason: 'duplicate' };
        lastNotice.set(key, Date.now());
        try {
            GM_notification({
                title: `Course: ${title}`, text: message, tag: `elb-${kind}`,
                onclick: () => { try { window.focus(); } catch { /* not allowed */ } },
            });
        } catch { /* GM_notification unavailable */ }
        try {
            if (modal?.open) modal.close();
            modal = notifications?.showModal({ title, message, theme: 'dark' });
            modalKind = kind;
        } catch { /* notifications.js unavailable */ }
        return { shown: true };
    }

    // Question and confirmation messages close by themselves once the slide
    // no longer needs that (answered, confirmed, moved on) or the autopilot
    // restarts. Other messages stay until dismissed.
    let modalKind = null;
    const RESOLVED_BY = { input: 'answer', confirm: 'confirm' };
    function closeResolvedNotice(needsType, { restart = false, resumed = false } = {}) {
        if (!modal?.open) return;
        if (resumed) {
            if (modalKind !== 'paused') return;
        } else {
            if (!(modalKind in RESOLVED_BY) && !(restart && modalKind === 'stopped')) return;
            if (!restart && needsType === RESOLVED_BY[modalKind]) return;
        }
        try {
            modal.close();
        } catch { /* already gone */ }
        modalKind = null;
    }

    function shiftRects(payload, off) {
        const shift = (o) => {
            if (o?.rect) o.rect = { ...o.rect, x: o.rect.x + Math.round(off.x), y: o.rect.y + Math.round(off.y) };
        };
        payload.controls?.forEach(shift);
        // `media` is an array in snapshots and a single object in act replies.
        [payload.media].flat().forEach(shift);
        shift(payload.target);
        shift(payload.after);
        shift(payload.control);
        return payload;
    }

    function hubReceive(d, offset) {
        if (d.frameId !== FRAME_ID) frames.set(d.frameId, { url: d.payload?.url ?? frames.get(d.frameId)?.url, seen: Date.now(), offset });
        if (d.reqId === 'hello') return;
        if (d.reqId === 'event') {
            onFrameEvent(d.frameId, d.payload || {});
            return;
        }
        const p = pending.get(d.reqId);
        if (!p) return;
        p.replies.push({ frameId: d.frameId, offset, ...shiftRects(d.payload, offset) });
        if (p.until?.(d.payload) || (p.expected && p.replies.length >= p.expected)) p.done();
    }

    function request(cmd, args = {}, target = '*', { timeout = 2500, until } = {}) {
        const reqId = Math.random().toString(36).slice(2);
        const msg = { ns: NS, dir: 'down', reqId, cmd, args, target };
        return new Promise((res) => {
            const p = { replies: [], until, expected: target === '*' ? frames.size + 1 : 1 };
            p.done = () => {
                clearTimeout(p.timer);
                pending.delete(reqId);
                res(p.replies);
            };
            p.timer = setTimeout(p.done, timeout);
            pending.set(reqId, p);
            relayDown(msg);
            if (target === '*' || target === FRAME_ID) handleCommand(msg);
        });
    }

    function pruneFrames(replies) {
        const live = new Set(replies.map((r) => r.frameId));
        for (const id of frames.keys()) if (!live.has(id)) frames.delete(id);
    }

    async function snapshot({ full = false, textMax = 3000, includeHost = false } = {}) {
        const replies = await request('snapshot', { full, textMax });
        pruneFrames(replies);
        const content = replies.filter((r) => includeHost || !r.isTop);
        for (const r of content) {
            if (r.text && !transcript.has(r.fingerprint)) transcript.set(r.fingerprint, { headings: r.headings, text: r.text });
        }
        return {
            at: new Date().toISOString(),
            paused: state.paused, pauseReason: state.pauseReason, dryRun: state.dryRun, settings: { ...setting },
            viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
            fingerprint: hash(content.map((r) => r.fingerprint).sort().join('|')),
            frames: content,
        };
    }

    async function act(id, { action = 'click', confirm = false, answer = false, timeout = 8000 } = {}) {
        const frameId = String(id).split(':')[0];
        const base = { paused: state.paused, dryRun: state.dryRun, confirm, answer, timeout };
        if (state.paused) {
            log('refused', `paused: ${state.pauseReason}`, { id, action });
            return { ok: false, reason: 'paused', pauseReason: state.pauseReason };
        }
        // Change detection runs inside the frame that owns the element.
        let [r] = await request('act', { ...base, id, action }, frameId, { timeout: timeout + 3000 });
        if (!r) return finishAct({ ok: false, reason: 'frame_no_answer' }, id, action);
        if (!r.ok || r.dryRun || action !== 'click') {
            // A locked control (disabled while the course plays feedback or
            // loads) was never clicked, so it isn't a failure.
            if (r.ok) state.failures = 0;
            else if (!POLICY_REASONS.has(r.reason) && r.reason !== 'disabled') state.failures++;
            return finishAct(r, id, action);
        }
        let changed = r.changed;
        if (!changed) {
            log('retry', 'no visible effect, trying keyboard activation', { id });
            [r] = await request('act', { ...base, id, action, method: 'keyboard' }, frameId, { timeout: timeout + 3000 });
            changed = !!r?.changed;
        }
        if (!r) return finishAct({ ok: false, reason: 'frame_no_answer' }, id, action);
        if (!changed) {
            state.failures++;
            r = { ...r, ok: false, reason: 'no_effect', coordinateFallback: r.target?.rect };
        } else {
            state.failures = 0;
        }
        return finishAct({ ...r, changed }, id, action);
    }

    function finishAct(r, id, action) {
        if (!r.ok && r.reason === 'frame_no_answer') state.failures++;
        if (state.failures >= 3 && !state.paused) pause(`${state.failures} consecutive actions failed`);
        const name = r.target?.name || r.media?.tag || '';
        const type = r.dryRun ? 'dry-run' : r.ok ? 'action' : POLICY_REASONS.has(r.reason) ? 'blocked' : 'failed';
        log(type, `${action} "${clip(name, 60)}"${r.reason ? ` (${r.reason})` : ''}`, { id });
        if (r.reason === 'needs_confirmation') notify('confirm', 'Confirmation needed', `"${clip(name, 80)}" needs your OK before it is clicked.`);
        return r;
    }

    async function waitForChange({ timeout = 15000 } = {}) {
        const replies = await request('waitChange', { timeout }, '*', { timeout: timeout + 2000, until: (p) => p.changed });
        return { changed: replies.some((r) => r.changed) };
    }

    async function waitForControl({ kind = 'advance', name, timeout = 60000 } = {}) {
        const replies = await request('waitControl', { kind, name, timeout }, '*', { timeout: timeout + 2000, until: (p) => p.found });
        const hit = replies.find((r) => r.found);
        return hit ? { found: true, frameId: hit.frameId, control: hit.control } : { found: false };
    }

    async function captions({ mediaId, since = 0 } = {}) {
        const target = mediaId ? String(mediaId).split(':')[0] : '*';
        const replies = await request('captions', { mediaId, since }, target, { timeout: 15000 });
        return replies.filter((r) => r.tracks?.length || r.live?.length).map((r) => ({
            frameId: r.frameId, url: r.url, tracks: r.tracks, live: r.live, liveTotal: r.liveTotal,
        }));
    }

    async function progress() {
        const replies = await request('snapshot', { textMax: 0 });
        return Object.assign({}, ...replies.map((r) => r.progress));
    }

    function pause(reason = 'manual') {
        state.paused = true;
        state.pauseReason = reason;
        store.set('paused', true);
        store.set('pauseReason', reason);
        log('pause', reason);
        if (reason !== 'paused from panel') notify('paused', 'Bridge paused', reason);
        if (pilot.running) pilotHalt('paused', null, { detail: reason });
    }

    function resume() {
        state.paused = false;
        state.pauseReason = '';
        state.failures = 0;
        store.set('paused', false);
        store.set('pauseReason', '');
        log('resume', 'resumed');
        closeResolvedNotice(undefined, { resumed: true });
    }

    function setDryRun(on) {
        state.dryRun = !!on;
        store.set('dryRun', state.dryRun);
        log('mode', `dry run ${state.dryRun ? 'on' : 'off'}`);
    }

    // ---------- Events ----------
    // Frames push slide, needs, answered, announce and media events; the hub
    // numbers them so a caller can ask for everything after `since`.

    const events = [];
    let eventSeq = 0;
    const eventWaiters = new Set();
    let listeners = 0;
    let lastNeeds = null;

    function pushEvent(type, data = {}) {
        const e = { seq: ++eventSeq, t: new Date().toISOString(), type, ...data };
        events.push(e);
        if (events.length > 500) events.shift();
        for (const w of [...eventWaiters]) w(e);
        return e;
    }

    function nextEvent(pred, timeout) {
        return new Promise((res) => {
            const done = () => {
                clearTimeout(tt);
                eventWaiters.delete(w);
            };
            const w = (e) => {
                if (!pred(e)) return;
                done();
                res(e);
            };
            const tt = setTimeout(() => {
                done();
                res(null);
            }, timeout);
            eventWaiters.add(w);
        });
    }

    // Counts callers waiting on events, so stops they will handle don't also
    // alert the user.
    async function listen(fn) {
        listeners++;
        try {
            return await fn();
        } finally {
            listeners--;
        }
    }

    async function getEvents({ since = 0, wait = 0, types } = {}) {
        const match = (e) => e.seq > since && (!types || types.includes(e.type));
        if (!events.some(match) && wait > 0) await listen(() => nextEvent(match, Math.min(wait, 40000)));
        return { last: eventSeq, events: events.filter(match).slice(-100) };
    }

    // ---------- Course record (script storage) ----------
    // One record per course in GM storage, so it survives reloads, closed
    // tabs and browser restarts. It holds course content and answers only,
    // never URLs, cookies or tokens.

    const COURSE = (() => {
        const m = location.pathname.match(/\/play\/(\d+)/);
        return m ? `go1-${m[1]}` : `page-${hash(HERE)}`;
    })();
    const RECORD_KEY = `record:${COURSE}`;
    const freshRecord = () => ({ course: COURSE, title: '', created: new Date().toISOString(), slides: {} });
    let record;
    try {
        record = GM_getValue(RECORD_KEY, null);
    } catch {
        record = null;
    }
    if (!record?.slides) record = freshRecord();
    let currentKey = null;
    let saveTimer;

    function saveRecord() {
        record.updated = new Date().toISOString();
        if (!record.title) record.title = clip(document.title, 200);
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            try {
                GM_setValue(RECORD_KEY, record);
            } catch { /* storage unavailable */ }
        }, 800);
    }

    function slideRec(key, info = {}) {
        record.slides[key] ||= { key, firstSeen: new Date().toISOString() };
        const s = record.slides[key];
        if (info.slide) {
            s.n = info.slide.n;
            s.total = info.slide.total;
        }
        if (info.title) s.title = info.title;
        if (info.lesson) {
            s.chapter = info.lesson.chapter;
            s.lesson = info.lesson.name;
            s.lessonIndex = info.lesson.index;
        }
        return s;
    }

    // Outline from the course menu: chapters in order, with the lessons of
    // each chapter that was expanded when it was read.
    function mergeOutline(chapters = []) {
        record.outline ||= [];
        for (const ch of chapters) {
            const have = record.outline.find((c) => c.n === ch.n && (ch.n !== null || c.name === ch.name));
            if (!have) record.outline.push({ ...ch });
            else if (ch.lessons.length) have.lessons = ch.lessons;
        }
        record.outline.sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
    }

    // Stores the slide's text, questions and caption-track transcripts.
    const capturing = new Set();
    const lastCapture = new Map();
    async function captureSlide(frameId, key) {
        if (capturing.has(key)) return;
        capturing.add(key);
        try {
            const [m] = await request('model', { textMax: 8000 }, frameId, { timeout: 4000 });
            if (!m || m.key !== key) return;
            const s = slideRec(key, m);
            // Slides reveal content in steps; keep every line seen, in order.
            const have = new Set((s.text || '').split('\n').map((l) => l.trim()).filter(Boolean));
            const added = m.text.split('\n').map((l) => l.trim()).filter((l) => l && !have.has(l) && (have.add(l), true));
            if (added.length) s.text = [s.text, ...added].filter(Boolean).join('\n');
            s.headings = [...new Set([...(s.headings || []), ...m.headings])].slice(0, 30);
            if (m.asks.length) s.asks = m.asks;
            if (m.questions.length) s.questions = m.questions.map((q) => ({ prompt: q.prompt, options: q.options.map((o) => o.name) }));
            if (m.media.some((x) => x.captionTracks)) {
                const [c] = await request('captions', { since: 1e9 }, frameId, { timeout: 15000 });
                const lines = [];
                for (const t of c?.tracks || []) {
                    const withCues = t.tracks.filter((x) => x.cues.length);
                    const track = withCues.find((x) => /^en/i.test(x.language || 'en')) || withCues[0];
                    if (track) lines.push(track.cues.map((q) => q.text).join(' '));
                }
                if (lines.length) s.transcript = [...new Set(lines)];
            }
            saveRecord();
        } finally {
            capturing.delete(key);
        }
    }

    const FEEDBACK_BAD = /\b(incorrect|not quite|that'?s (wrong|not right)|try again|wrong answer)\b/i;
    const FEEDBACK_HINT = /\b(select all (of )?the correct|remove (any|the) incorrect|in order to continue)\b/i;
    const FEEDBACK_GOOD =/\b(that'?s (correct|right)|correct!|you got it|well done|great job|way to go|nice work|good job)|^\s*correct[.!]?\s*$/i;
    let pendingAnswer = 0;

    function onFrameEvent(frameId, p) {
        const { event, ...data } = p;
        if (event === 'complete') {
            pushEvent('complete', data);
            notify('complete', 'Course complete', `The course reported ${data.key} = ${data.value}.`);
            if (pilot.running) pilotHalt('complete', null);
            return;
        }
        if (event === 'slide') {
            // The same slide got a more specific key (title, then menu lesson,
            // then slide number): fold the earlier entry into the new one.
            const prev = currentKey && record.slides[currentKey];
            const rank = (k) => (k.startsWith('slide-') ? 3 : k.startsWith('lesson-') ? 2 : 1);
            if (prev && data.key !== currentKey && rank(data.key) > rank(currentKey) && prev.title === data.title) {
                const into = slideRec(data.key, data);
                for (const [k, v] of Object.entries(prev)) if (!(k in into) || k === 'live') into[k] = k === 'live' ? [...(v || []), ...(into.live || [])] : v;
                into.key = data.key;
                delete record.slides[currentKey];
                const tried = pilot.clicked.get(currentKey);
                if (tried) pilot.clicked.set(data.key, new Set([...tried, ...(pilot.clicked.get(data.key) || [])]));
                pilot.mergedTo = data.key;
            }
            currentKey = data.key;
            slideRec(data.key, data).lastSeen = new Date().toISOString();
            saveRecord();
            captureSlide(frameId, data.key);
        } else if (event === 'needs') {
            currentKey = data.key;
            lastNeeds = data;
            closeResolvedNotice(data.needs?.type);
            // What the slide needs changes as it reveals content; capture
            // again, at most every 2 s per slide.
            if (Date.now() - (lastCapture.get(data.key) || 0) > 2000) {
                lastCapture.set(data.key, Date.now());
                captureSlide(frameId, data.key);
            }
        } else if (event === 'answered') {
            const s = slideRec(data.key);
            const by = Date.now() - pendingAnswer < 15000 ? 'agent' : 'user';
            if (s.answer?.choice !== data.choice) {
                s.answer = { prompt: data.prompt, options: data.options, choice: data.choice, by, at: new Date().toISOString() };
                saveRecord();
            }
        } else if (event === 'announce') {
            const n = data.text.match(/^Slide (\d+) of \d+$/i);
            if (n) currentKey = `slide-${n[1]}`;
            if (currentKey) {
                const s = slideRec(currentKey);
                s.live ||= [];
                if (s.live.at(-1) !== data.text) s.live.push(data.text);
                if (s.live.length > 80) s.live.splice(0, s.live.length - 80);
                // Instructions ("select all of the correct answers and remove
                // any incorrect answers") mention correctness but aren't a result.
                const hint = FEEDBACK_HINT.test(data.text);
                const result = hint ? null : FEEDBACK_BAD.test(data.text) ? 'incorrect' : FEEDBACK_GOOD.test(data.text) ? 'correct' : null;
                if (result && data.source === 'announcement') {
                    s.result = result;
                    s.feedback = clip(data.text, 300);
                    pushEvent('feedback', { key: currentKey, result, text: s.feedback });
                }
                saveRecord();
            }
        } else if (event === 'media' && data.state === 'ended' && currentKey) {
            captureSlide(frameId, currentKey);
        }
        pushEvent(event, { frameId, ...data });
        if (event === 'slide' || event === 'needs') renderPanel();
    }

    const STOPWORDS = new Set('that this with what which from have your about there their they them were been will would could should into when where does more than then also only just like some such these those other each very dont choose correct answer answers select'.split(' '));
    function search(q, n = 5) {
        const words = [...new Set((String(q).toLowerCase().match(/[a-z0-9']{4,}/g) || []).filter((w) => !STOPWORDS.has(w)))];
        if (!words.length) return [];
        const out = [];
        for (const s of Object.values(record.slides)) {
            const body = [s.title, s.text, ...(s.transcript || []), ...(s.live || [])].filter(Boolean).join('\n');
            const low = body.toLowerCase();
            const score = words.filter((w) => low.includes(w)).length;
            if (!score) continue;
            const best = body.split(/(?<=[.!?])\s+|\n+/)
                .map((t) => ({ t, k: words.filter((w) => t.toLowerCase().includes(w)).length }))
                .sort((a, b) => b.k - a.k)[0];
            out.push({ key: s.key, n: s.n, title: s.title, score, snippet: clip(best?.t, 300) });
        }
        return out.sort((a, b) => b.score - a.score).slice(0, n);
    }

    function recordApi({ key, full = false } = {}) {
        if (key) return record.slides[key] || null;
        const slides = Object.values(record.slides).sort((a, b) => (a.n ?? 1e9) - (b.n ?? 1e9));
        if (full) return { ...record, slides };
        return {
            course: record.course, title: record.title, updated: record.updated, count: slides.length,
            outline: (record.outline || []).map((c) => `${c.n ?? '-'} ${c.name}${c.lessons.length ? ` (${c.lessons.length} lessons)` : ''}`),
            slides: slides.map((s) => ({
                key: s.key, n: s.n, title: s.title, transcript: !!s.transcript,
                ...(s.lesson ? { chapter: s.chapter?.n, lesson: s.lesson, lessonIndex: s.lessonIndex } : {}),
                ...(s.answer ? { answer: s.answer.choice, by: s.answer.by } : {}), ...(s.result ? { result: s.result } : {}),
            })),
        };
    }

    // ---------- Page model ----------

    function pickContent(replies) {
        const score = (r) => (r.slide ? 1000 : 0) + (r.hasContent ? 100 : 0) + (r.media?.length || 0) * 5
            + Object.values(r.choices || {}).flat().length;
        return replies.filter((r) => !r.isTop && r.needs).sort((a, b) => score(b) - score(a))[0] || null;
    }

    async function page({ textMax = 1500 } = {}) {
        const replies = await request('model', { textMax });
        pruneFrames(replies);
        const m = pickContent(replies);
        const base = { at: new Date().toISOString(), paused: state.paused, dryRun: state.dryRun, autopilot: pilotStatus() };
        if (!m) return { ...base, frameId: null, needs: { type: 'no_course' } };
        // Read only: slide events own the record and the current slide, so a
        // reply that arrives late can't bring back a key already merged.
        const s = record.slides[m.key] || {};
        const { isTop, offset, hasContent, url, ...rest } = m;
        return { ...base, ...rest, answer: s.answer || null, result: s.result || null };
    }

    // ---------- Autopilot ----------
    // Does the routine steps itself (play, wait for narration, Next, open
    // reveals) and stops with everything needed to decide when a slide needs
    // an answer, a confirmation, or something it doesn't recognise.

    const pilot = {
        running: false, runId: 0, steps: 0, lastStop: null, clicked: new Map(), repeat: { sig: '', n: 0 },
        tocTried: new Set(), tocFailures: 0,
    };

    function pilotStatus() {
        const ls = pilot.lastStop;
        return { running: pilot.running, steps: pilot.steps, lastStop: ls ? { reason: ls.reason, at: ls.at, slide: ls.slide, key: ls.key } : null };
    }

    function stopPackage(pg) {
        if (!pg?.frameId) return {};
        const query = [...(pg.asks || []), pg.questions?.[0]?.prompt, pg.title].filter(Boolean).join(' ');
        return {
            slide: pg.slide, key: pg.key, title: pg.title, needs: pg.needs, asks: pg.asks,
            question: pg.questions.find((q) => !q.answered) || pg.questions[0] || null,
            choices: { advance: pg.choices.advance, gated: pg.choices.gated, media: pg.choices.media, other: pg.choices.other },
            text: clip(pg.text, 1500),
            related: pg.needs.type === 'answer' ? search(query, 3) : [],
        };
    }

    function pilotHalt(reason, pg, extra = {}) {
        pilot.running = false;
        pilot.runId++;
        store.set('autopilot', false);
        pilot.lastStop = { reason, at: new Date().toISOString(), ...stopPackage(pg), ...extra };
        log('autopilot', `stopped: ${reason}${pg?.slide ? ` on slide ${pg.slide.n}` : ''}`);
        pushEvent('autopilot', { state: 'stopped', reason, key: pg?.key, slide: pg?.slide });
        renderPanel();
        // A caller waiting on events handles the stop itself; the user is
        // alerted when nobody is listening, and always for confirmations.
        // A pause has already notified.
        if (['stopped by user', 'complete', 'paused'].includes(reason)) return;
        if (listeners > 0 && reason !== 'confirm') return;
        const where = pg?.slide ? `Slide ${pg.slide.n}` : 'The course';
        if (reason === 'answer') notify('input', 'Question waiting', `${where}: ${clip(pg?.asks?.[0] || 'a question needs an answer.', 200)}`);
        else if (reason === 'confirm') notify('confirm', 'Confirmation needed', `${where}: "${clip(pg?.needs?.name, 80)}" needs your OK.`);
        else notify('stopped', 'Autopilot stopped', `${where}: ${reason.replace(/_/g, ' ')}.`);
    }

    function pilotStart() {
        if (pilot.running) return { ok: true, already: true };
        if (state.paused) return { ok: false, reason: 'paused' };
        if (state.dryRun) return { ok: false, reason: 'dry_run' };
        closeResolvedNotice(undefined, { restart: true });
        pilot.running = true;
        pilot.lastStop = null;
        pilot.repeat = { sig: '', n: 0 };
        const id = ++pilot.runId;
        store.set('autopilot', true);
        log('autopilot', 'started');
        pushEvent('autopilot', { state: 'running' });
        renderPanel();
        pilotLoop(id).catch((err) => {
            if (pilot.runId === id) pilotHalt('error', null, { error: String(err?.message || err) });
        });
        return { ok: true };
    }

    function pilotStop(reason = 'stopped by user') {
        if (!pilot.running) return { ok: true, already: true };
        pilotHalt(reason, null);
        return { ok: true };
    }

    const isNav = (e) => e.type === 'needs' || e.type === 'slide';

    async function pilotLoop(id) {
        const live = () => pilot.running && pilot.runId === id;
        // Each click re-checks that this run is still live, so a stop or
        // pause takes effect before the next action, even mid-step.
        const STOPPED = { ok: false, reason: 'stopped' };
        const pact = (target, opts) => (live() && !state.paused ? act(target, opts) : Promise.resolve(STOPPED));
        let noCourse = 0;
        while (live()) {
            if (state.paused) return pilotHalt('paused', null, { detail: state.pauseReason });
            const pg = await page({ textMax: 2500 });
            if (!live()) return;
            if (!pg.frameId) {
                if (++noCourse > 20) return pilotHalt('no_course', null);
                await nextEvent(isNav, 1500);
                continue;
            }
            noCourse = 0;
            // A new slide (or a revisit) starts with nothing tried, unless its
            // key only changed because the slide's number appeared.
            if (pg.key !== pilot.lastKey) {
                if (pilot.mergedTo !== pg.key) pilot.clicked.delete(pg.key);
                pilot.lastKey = pg.key;
            }
            // No slide number: read the position from the course menu, once
            // per slide. Two failures turn this off for the session.
            if (pg.key.startsWith('title-') && !pilot.tocTried.has(pg.key) && pilot.tocFailures < 2) {
                pilot.tocTried.add(pg.key);
                const t = await toc({ frameId: pg.frameId });
                if (!t.ok) pilot.tocFailures++;
                if (t.ok && t.closed === false) return pilotHalt('menu_left_open', pg);
                continue;
            }
            const nd = pg.needs;
            // Trying a different play or reveal control is progress, not a repeat.
            const triedCount = ['play', 'interact'].includes(nd.type) ? pilot.clicked.get(pg.key)?.size || 0 : '';
            const sig = `${pg.key}|${nd.type}|${nd.id || ''}|${triedCount}`;
            pilot.repeat = pilot.repeat.sig === sig ? { sig, n: pilot.repeat.n + 1 } : { sig, n: 1 };
            if (pilot.repeat.n > 4 && !['wait_media', 'wait', 'interact'].includes(nd.type)) return pilotHalt('stuck', pg);
            if (nd.type === 'answer') return pilotHalt('answer', pg);
            if (nd.type === 'confirm') return pilotHalt('confirm', pg);
            pilot.steps++;
            if (nd.type === 'next') {
                const seq0 = eventSeq;
                const r = await pact(nd.id);
                if (r === STOPPED) return;
                // A slide change can swallow the frame's reply to the click
                // itself; that's success if the course moved on.
                if (!r.ok && r.reason === 'frame_no_answer') {
                    const newSlide = (e) => e.type === 'slide' && e.key !== pg.key;
                    const changed = events.some((e) => e.seq > seq0 && newSlide(e)) || await nextEvent(newSlide, 6000);
                    if (changed) {
                        state.failures = 0;
                        log('retry', `no reply to "${clip(nd.name, 40)}", but the slide changed; continuing`);
                        continue;
                    }
                }
                if (!r.ok) return pilotHalt('act_failed', pg, { act: { reason: r.reason, name: nd.name } });
                // The course announced another slide but hasn't rendered it
                // yet, and the old Next button can still be clicked: wait for
                // the slide to change instead of clicking it again.
                const isSlideAnn = (e) => e.type === 'announce' && /^Slide \d+ of \d+$/i.test(e.text)
                    && !(pg.slide && e.text.startsWith(`Slide ${pg.slide.n} `));
                const announced = events.some((e) => e.seq > seq0 && isSlideAnn(e))
                    || await nextEvent(isSlideAnn, 600);
                const moved = (e) => e.type === 'slide' && e.key !== pg.key && !(pg.slide && e.slide?.n === pg.slide.n);
                if (announced && !events.some((e) => e.seq > seq0 && moved(e))) await nextEvent(moved, 8000);
            } else if (nd.type === 'wait_media') {
                const ms = Math.min(90000, ((nd.remaining || 20) + 8) * 1000);
                await nextEvent((e) => isNav(e) || (e.type === 'media' && e.state !== 'playing'), ms);
            } else if (nd.type === 'play') {
                const tried = pilot.clicked.get(pg.key) || new Set();
                pilot.clicked.set(pg.key, tried);
                const c = nd.candidates.find((x) => !tried.has(x.name));
                let r = null;
                if (c) {
                    tried.add(c.name);
                    r = await pact(c.id);
                    if (r === STOPPED) return;
                }
                if (!r?.ok) r = await pact(nd.mediaId, { action: 'play' });
                if (r === STOPPED) return;
                if (!r.ok) return pilotHalt('play_failed', pg, { act: { reason: r.reason, error: r.error } });
                await nextEvent((e) => e.type === 'media' || isNav(e), 3000);
            } else if (nd.type === 'interact') {
                const tried = pilot.clicked.get(pg.key) || new Set();
                pilot.clicked.set(pg.key, tried);
                const c = nd.candidates.find((x) => !tried.has(x.tryKey || x.name));
                if (!c) {
                    if (pilot.repeat.n >= 3) return pilotHalt('unknown', pg);
                    await nextEvent(isNav, 10000);
                    continue;
                }
                tried.add(c.tryKey || c.name);
                const r = await pact(c.id);
                if (r === STOPPED) return;
                if (!r.ok && !['no_effect', 'disabled'].includes(r.reason)) return pilotHalt('act_failed', pg, { act: { reason: r.reason, name: c.name } });
            } else {
                if (pilot.repeat.n >= 3) return pilotHalt('unknown', pg);
                await nextEvent(isNav, 10000);
            }
        }
    }

    // Reads the course menu in the content frame (opening and closing it if
    // needed) and stores the outline.
    async function toc({ frameId } = {}) {
        if (state.paused) return { ok: false, reason: 'paused' };
        if (state.dryRun) return { ok: false, reason: 'dry_run' };
        const target = frameId || (await page({ textMax: 0 })).frameId;
        if (!target) return { ok: false, reason: 'no_course' };
        const [r] = await request('toc', {}, target, { timeout: 10000 });
        if (!r) return { ok: false, reason: 'frame_no_answer' };
        if (r.chapters) {
            mergeOutline(r.chapters);
            saveRecord();
        }
        log(r.ok ? 'toc' : 'failed', r.ok
            ? `menu: chapter ${r.current.chapter.n ?? '?'}, lesson ${r.current.index} "${clip(r.current.name, 60)}" (${r.method}, closed: ${r.closed})`
            : `menu not read (${r.reason})`);
        const { frameId: _f, offset: _o, ...rest } = r;
        return rest;
    }

    async function pilotWait({ timeout = 38000 } = {}) {
        if (pilot.running) {
            await listen(() => nextEvent((e) => e.type === 'autopilot' && e.state === 'stopped', Math.min(timeout, 40000)));
        }
        return { ...pilotStatus(), stop: pilot.lastStop, now: lastNeeds };
    }

    // Answers through the same gates as act() (Auto answer on, answer flag),
    // records choice and result, and restarts the autopilot if a question
    // stopped it.
    async function answer(id, { resume = true } = {}) {
        const seq0 = eventSeq;
        pendingAnswer = Date.now();
        const r = await act(id, { answer: true });
        if (!r.ok) return r;
        const fb = events.find((e) => e.seq > seq0 && e.type === 'feedback')
            || await nextEvent((e) => e.type === 'feedback', 3000);
        const s = currentKey ? record.slides[currentKey] : null;
        const choice = cleanName(r.target?.name);
        // Multi-select and matching questions take several clicks; the record
        // keeps every choice in order, this call reports its own.
        if (s && !s.answer) {
            s.answer = { choice, by: 'agent', at: new Date().toISOString() };
            saveRecord();
        } else if (s && choice && !s.answer.choice.split(' + ').includes(choice)) {
            s.answer.choice = `${s.answer.choice} + ${choice}`;
            saveRecord();
        }
        const out = {
            ok: true, key: currentKey, choice, allChoices: s?.answer?.choice ?? choice,
            result: fb?.result || 'unknown', feedback: fb?.text || null,
        };
        if (resume && !pilot.running && pilot.lastStop?.reason === 'answer') out.autopilot = pilotStart();
        return out;
    }

    // ---------- Panel ----------
    // Collapsible and movable so it never has to sit on top of course
    // controls. Moving: drag the grip, click the grip to send the panel to the
    // next corner, or focus the grip and use the arrow keys (Shift for bigger
    // steps). Position and collapsed state are kept in the script's storage.

    let panel;
    let panelState = { collapsed: true, x: null, y: null };
    try {
        panelState = { ...panelState, ...(GM_getValue('panel', {}) || {}) };
    } catch { /* storage unavailable: defaults */ }

    function mk(tag, attrs = {}, text = '') {
        const e = document.createElement(tag);
        for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
        if (text) e.textContent = text;
        return e;
    }

    function savePanel() {
        try {
            GM_setValue('panel', panelState);
        } catch { /* storage unavailable */ }
    }

    // Keeps the panel fully on screen with an 8px margin.
    function placePanel(x, y) {
        const r = panel.getBoundingClientRect();
        panelState.x = Math.round(Math.min(Math.max(8, x), Math.max(8, innerWidth - r.width - 8)));
        panelState.y = Math.round(Math.min(Math.max(8, y), Math.max(8, innerHeight - r.height - 8)));
        panel.style.left = `${panelState.x}px`;
        panel.style.top = `${panelState.y}px`;
    }

    function nextCorner() {
        const r = panel.getBoundingClientRect();
        const right = innerWidth - r.width - 8;
        const bottom = innerHeight - r.height - 8;
        const corners = [[right, 8], [right, bottom], [8, bottom], [8, 8]];
        const near = (a, b) => Math.abs(a - b) < 4;
        const i = corners.findIndex(([x, y]) => near(x, r.left) && near(y, r.top));
        const [x, y] = corners[(i + 1) % corners.length];
        placePanel(x, y);
        savePanel();
    }

    const PANEL_CSS = `
        section[data-elb-panel][data-elb-panel] {
            all: initial; position: fixed; z-index: 2147483647; box-sizing: border-box;
            width: max-content; max-width: min(320px, calc(100vw - 16px));
            background: #1c2230; color: #eef1f6; border: 1px solid #5a6578; border-radius: 10px;
            box-shadow: 0 6px 20px rgba(10, 14, 22, 0.45);
            font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
        }
        section[data-elb-panel] * { box-sizing: border-box; font: inherit; color: inherit; }
        section[data-elb-panel] .elb-head { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 4px 6px; }
        section[data-elb-panel] .elb-title { font-weight: 650; }
        section[data-elb-panel] .elb-state { display: inline-flex; align-items: center; gap: 6px; color: #b7c0cf; margin-right: auto; }
        section[data-elb-panel] .elb-dot { width: 8px; height: 8px; border-radius: 50%; background: #5fd68a; flex: none; }
        section[data-elb-panel][data-state="paused"] .elb-dot { background: #f2b84b; }
        section[data-elb-panel][data-state="dry"] .elb-dot { background: #7cc4ff; }
        section[data-elb-panel][data-state="pilot"] .elb-dot { background: #c3a6ff; }
        section[data-elb-panel] .elb-slide { margin: 0 0 6px; color: #eef1f6; }
        section[data-elb-panel] button {
            all: unset; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;
            min-width: 28px; min-height: 28px; padding: 0 10px; border-radius: 6px; cursor: pointer;
            border: 1px solid #8a96ab; background: #2a3242; color: #eef1f6; font-weight: 600;
        }
        section[data-elb-panel] button:hover { background: #343e52; }
        section[data-elb-panel] button:focus-visible { outline: 2px solid #7cc4ff; outline-offset: 2px; }
        section[data-elb-panel] button[aria-pressed="true"] { background: #7cc4ff; border-color: #7cc4ff; color: #10202e; }
        section[data-elb-panel] .elb-grip { padding: 0; cursor: grab; touch-action: none; border-color: transparent; background: transparent; color: #b7c0cf; letter-spacing: -1px; }
        section[data-elb-panel] .elb-grip:active { cursor: grabbing; }
        section[data-elb-panel] .elb-toggle { padding: 0; border-color: transparent; background: transparent; }
        section[data-elb-panel] .elb-body { padding: 2px 10px 0; }
        section[data-elb-panel] .elb-body[hidden] { display: none; }
        section[data-elb-panel] .elb-actions { display: flex; gap: 8px; margin: 4px 0 8px; }
        section[data-elb-panel] ul { list-style: none; margin: 0; padding: 0; color: #b7c0cf; }
        section[data-elb-panel] li { margin: 0; padding: 0; }
        section[data-elb-panel] .elb-last { display: block; margin: 0; padding: 8px 10px 10px; color: #eef1f6; font-weight: 400; overflow-wrap: anywhere; }
        section[data-elb-panel][data-collapsed] .elb-last {
            position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
        }`;

    function buildPanel() {
        panel = mk('section', { 'data-elb-panel': '', 'aria-label': 'E-Learning Bridge' });
        const grip = mk('button', { type: 'button', class: 'elb-grip', 'aria-label': 'Move panel', 'aria-describedby': 'elb-grip-hint' }, '⠿');
        const hint = mk('span', { id: 'elb-grip-hint', hidden: '' }, 'Drag, press arrow keys, or click to move it to the next corner.');
        const toggle = mk('button', { type: 'button', class: 'elb-toggle', 'aria-controls': 'elb-body' });
        const head = mk('div', { class: 'elb-head' });
        const stateEl = mk('span', { class: 'elb-state' });
        stateEl.append(mk('span', { class: 'elb-dot', 'aria-hidden': 'true' }), mk('span', { 'data-elb-status': '' }));
        head.append(grip, hint, mk('span', { class: 'elb-title' }, 'Bridge'), stateEl, toggle);

        const body = mk('div', { id: 'elb-body', class: 'elb-body' });
        const pauseBtn = mk('button', { type: 'button', 'data-elb-pause': '' });
        const dryBtn = mk('button', { type: 'button', 'data-elb-dry': '', 'aria-pressed': 'false' }, 'Dry run');
        const pilotBtn = mk('button', { type: 'button', 'data-elb-pilot': '' });
        const actions = mk('div', { class: 'elb-actions' });
        actions.append(pilotBtn, pauseBtn, dryBtn);
        body.append(actions, mk('p', { class: 'elb-slide', 'data-elb-slide': '' }), mk('ul', { 'data-elb-settings': '', 'aria-label': 'Settings' }));
        pilotBtn.addEventListener('click', () => (pilot.running ? pilotStop() : pilotStart()));

        panel.append(mk('style', {}, PANEL_CSS), head, body, mk('p', { class: 'elb-last', 'data-elb-last': '', role: 'status' }));

        pauseBtn.addEventListener('click', () => (state.paused ? resume() : pause('paused from panel')));
        dryBtn.addEventListener('click', () => setDryRun(!state.dryRun));
        toggle.addEventListener('click', () => {
            panelState.collapsed = !panelState.collapsed;
            renderPanel();
            placePanel(panelState.x, panelState.y);
            savePanel();
        });

        let drag = null;
        let dragged = false;
        grip.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            const r = panel.getBoundingClientRect();
            drag = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false };
            grip.setPointerCapture(e.pointerId);
        });
        grip.addEventListener('pointermove', (e) => {
            if (!drag) return;
            const dx = e.clientX - drag.sx;
            const dy = e.clientY - drag.sy;
            if (!drag.moved && Math.hypot(dx, dy) < 4) return;
            drag.moved = true;
            placePanel(drag.ox + dx, drag.oy + dy);
        });
        const endDrag = () => {
            if (!drag) return;
            dragged = drag.moved;
            if (drag.moved) savePanel();
            drag = null;
        };
        grip.addEventListener('pointerup', endDrag);
        grip.addEventListener('pointercancel', endDrag);
        grip.addEventListener('click', () => {
            if (dragged) {
                dragged = false;
                return;
            }
            nextCorner();
        });
        grip.addEventListener('keydown', (e) => {
            const step = e.shiftKey ? 64 : 16;
            const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
            if (!move) return;
            e.preventDefault();
            placePanel(panelState.x + move[0], panelState.y + move[1]);
            savePanel();
        });
        addEventListener('resize', () => placePanel(panelState.x, panelState.y));

        document.body.append(panel);
        renderPanel(logEntries.at(-1));
        // Default: top-right corner, clear of course controls lower down.
        if (panelState.x === null) placePanel(innerWidth, 8);
        else placePanel(panelState.x, panelState.y);
    }

    function renderPanel(entry) {
        if (!panel) return;
        const word = state.paused ? 'paused' : state.dryRun ? 'dry run' : pilot.running ? 'autopilot' : 'active';
        panel.dataset.state = state.paused ? 'paused' : state.dryRun ? 'dry' : pilot.running ? 'pilot' : 'active';
        panel.querySelector('[data-elb-pilot]').textContent = pilot.running ? 'Stop autopilot' : 'Start autopilot';
        const nd = lastNeeds;
        const step = nd && {
            answer: 'answer the question', next: 'Next', wait_media: `narration, ${Math.round(nd.needs.remaining || 0)}s left`,
            play: 'press play', confirm: 'your confirmation', interact: 'explore the slide', wait: 'waiting',
        }[nd.needs.type];
        const stop = !pilot.running && pilot.lastStop ? ` · stopped: ${pilot.lastStop.reason.replace(/_/g, ' ')}` : '';
        panel.querySelector('[data-elb-slide]').textContent = nd
            ? `${nd.slide ? `Slide ${nd.slide.n} of ${nd.slide.total}` : 'Course'} · next step: ${step || nd.needs.type}${stop}`
            : `Waiting for the course${stop}`;
        panel.querySelector('[data-elb-status]').textContent = word;
        if (panelState.collapsed) panel.setAttribute('data-collapsed', '');
        else panel.removeAttribute('data-collapsed');
        const toggle = panel.querySelector('.elb-toggle');
        toggle.textContent = panelState.collapsed ? '+' : '–';
        toggle.setAttribute('aria-expanded', String(!panelState.collapsed));
        toggle.setAttribute('aria-label', panelState.collapsed ? 'Show bridge controls' : 'Hide bridge controls');
        panel.querySelector('#elb-body').hidden = panelState.collapsed;
        panel.querySelector('[data-elb-pause]').textContent = state.paused ? 'Resume' : 'Pause';
        panel.querySelector('[data-elb-dry]').setAttribute('aria-pressed', String(state.dryRun));
        const list = panel.querySelector('[data-elb-settings]');
        list.replaceChildren(...Object.keys(SETTINGS).map((k) => mk('li', {}, `${SETTINGS[k].label}: ${setting[k] ? 'on' : 'off'}`)));
        if (entry) panel.querySelector('[data-elb-last]').textContent = `${entry.type}: ${entry.msg}`;
    }

    // ---------- Public API ----------

    const api = {
        version: VERSION,
        status: () => ({
            paused: state.paused, pauseReason: state.pauseReason, dryRun: state.dryRun, settings: { ...setting },
            libraries: { settings: !!settingsLib, notifications: !!notifications, gmNotification: typeof GM_notification === 'function' },
            failures: state.failures, frames: [...frames].map(([id, f]) => ({ id, url: f.url, offset: f.offset })),
            logSize: logEntries.length, autopilot: pilotStatus(), course: COURSE, recordSlides: Object.keys(record.slides).length,
            lastEvent: eventSeq,
        }),
        page,
        events: getEvents,
        autopilot: { start: pilotStart, stop: () => pilotStop(), status: pilotStatus, wait: pilotWait },
        answer,
        toc,
        record: recordApi,
        search,
        clearRecord: () => {
            record = freshRecord();
            saveRecord();
            log('record', 'cleared');
            return { cleared: true };
        },
        snapshot,
        act,
        play: (id, o = {}) => act(id, { ...o, action: 'play' }),
        waitMedia: (id, o = {}) => act(id, { timeout: 60000, ...o, action: 'waitMedia' }),
        scrollEnd: (frameId, o = {}) => act(`${frameId}:0`, { ...o, action: 'scrollEnd' }),
        waitForChange,
        waitForControl,
        captions,
        progress,
        notify: (title, message, kind = 'input') => notify(kind, clip(title, 80), clip(message, 300)),
        // The modal covers the page, so real clicks land on it until it closes.
        dismiss: () => {
            const open = !!modal?.open;
            if (open) modal.close();
            return { closed: open };
        },
        pause,
        resume,
        setDryRun,
        log: (n = 30) => logEntries.slice(-n),
        note: (msg) => log('note', clip(msg, 300)),
        transcript: () => [...transcript.values()],
    };
    window.__elb = api;
    if (typeof unsafeWindow !== 'undefined') unsafeWindow.__elb = api;

    ready(() => {
        buildPanel();
        log('ready', `hub ${FRAME_ID} on ${location.hostname}`);
        request('ping').then(pruneFrames);
        if (store.get('autopilot', false)) {
            if (setting.autoResume) {
                log('autopilot', 'resuming after reload');
                pilotStart();
            } else {
                store.set('autopilot', false);
                log('autopilot', 'was running before the reload; left stopped (auto-resume is off)');
            }
        }
    });
})();
