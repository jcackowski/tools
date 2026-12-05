// ==UserScript==
// @name         E-Learning Bridge
// @namespace    github.com/jcackowski/tools
// @version      0.2.1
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

    const VERSION = '0.2.1';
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
    };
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

    function visibility(el) {
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return { visible: false };
        const shown = el.checkVisibility
            ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
            : getComputedStyle(el).visibility !== 'hidden';
        if (!shown || el.closest('[aria-hidden="true"],[inert]')) return { visible: false };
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
            visible: true, inView, obscured,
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
        if (ANSWER_ROLES.has(role) || toggleGroupOf(el)
            || el.closest('[role=radiogroup],[role=listbox],[role=group][aria-label*="answer" i]')) return 'answer';
        if (GATED.test(name)) return 'gated';
        if (ADVANCE.test(name)) return 'advance';
        if (BACK.test(name)) return 'back';
        if (/\b(play|replay|watch)\b/i.test(name)) return 'media';
        return 'other';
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
            liveLines.push({ t: new Date().toISOString(), source: announce ? 'announcement' : 'caption', text });
            if (liveLines.length > 1000) liveLines.shift();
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
        return collectControls(false).find((c) => !c.disabled && !c.obscured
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
        return { ok: true, changed, method, target: el.isConnected ? describe(el) : target };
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
            new MutationObserver(() => {
                clearTimeout(liveTimer);
                liveTimer = setTimeout(scanLive, 100);
            }).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
            scanLive();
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
        } catch { /* notifications.js unavailable */ }
        return { shown: true };
    }

    function shiftRects(payload, off) {
        const shift = (o) => {
            if (o?.rect) o.rect = { ...o.rect, x: o.rect.x + Math.round(off.x), y: o.rect.y + Math.round(off.y) };
        };
        payload.controls?.forEach(shift);
        // `media` is an array in snapshots and a single object in act replies.
        [payload.media].flat().forEach(shift);
        shift(payload.target);
        shift(payload.control);
        return payload;
    }

    function hubReceive(d, offset) {
        if (d.frameId !== FRAME_ID) frames.set(d.frameId, { url: d.payload?.url ?? frames.get(d.frameId)?.url, seen: Date.now(), offset });
        if (d.reqId === 'hello') return;
        if (d.reqId === 'event') {
            if (d.payload?.event === 'complete') notify('complete', 'Course complete', `The course reported ${d.payload.key} = ${d.payload.value}.`);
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

    async function combinedFingerprint() {
        const replies = await request('snapshot', { textMax: 600 });
        return hash(replies.filter((r) => !r.isTop).map((r) => r.fingerprint).sort().join('|'));
    }

    async function act(id, { action = 'click', confirm = false, answer = false, timeout = 8000 } = {}) {
        const frameId = String(id).split(':')[0];
        const base = { paused: state.paused, dryRun: state.dryRun, confirm, answer, timeout };
        if (state.paused) {
            log('refused', `paused: ${state.pauseReason}`, { id, action });
            return { ok: false, reason: 'paused', pauseReason: state.pauseReason };
        }
        const before = action === 'click' ? await combinedFingerprint() : null;
        let [r] = await request('act', { ...base, id, action }, frameId, { timeout: timeout + 3000 });
        if (!r) return finishAct({ ok: false, reason: 'frame_no_answer' }, id, action);
        if (!r.ok || r.dryRun || action !== 'click') {
            if (r.ok) state.failures = 0;
            else if (!POLICY_REASONS.has(r.reason)) state.failures++;
            return finishAct(r, id, action);
        }
        let changed = r.changed || (await combinedFingerprint()) !== before;
        if (!changed) {
            log('retry', 'no visible effect, trying keyboard activation', { id });
            [r] = await request('act', { ...base, id, action, method: 'keyboard' }, frameId, { timeout: timeout + 3000 });
            changed = !!r && (r.changed || (await combinedFingerprint()) !== before);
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
    }

    function resume() {
        state.paused = false;
        state.pauseReason = '';
        state.failures = 0;
        store.set('paused', false);
        store.set('pauseReason', '');
        log('resume', 'resumed');
    }

    function setDryRun(on) {
        state.dryRun = !!on;
        store.set('dryRun', state.dryRun);
        log('mode', `dry run ${state.dryRun ? 'on' : 'off'}`);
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
        const actions = mk('div', { class: 'elb-actions' });
        actions.append(pauseBtn, dryBtn);
        body.append(actions, mk('ul', { 'data-elb-settings': '', 'aria-label': 'Settings' }));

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
        const word = state.paused ? 'paused' : state.dryRun ? 'dry run' : 'active';
        panel.dataset.state = state.paused ? 'paused' : state.dryRun ? 'dry' : 'active';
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
            logSize: logEntries.length,
        }),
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
    });
})();
