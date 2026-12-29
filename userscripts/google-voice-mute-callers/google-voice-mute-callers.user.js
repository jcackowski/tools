// ==UserScript==
// @name         Google Voice Mute Callers
// @namespace    github.com/jcackowski/tools
// @version      0.1.0
// @description  Silences the ring for callers you choose in Google Voice, with a Mute button on each caller and a Muted label in the call list.
// @author       Jay Cackowski
// @homepageURL  https://github.com/jcackowski/tools
// @supportURL   https://github.com/jcackowski/tools/issues
// @license      MIT
// @icon         https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/icon.svg
// @match        https://voice.google.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        unsafeWindow
// @run-at       document-start
// @downloadURL  https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/google-voice-mute-callers/google-voice-mute-callers.user.js
// @updateURL    https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/google-voice-mute-callers/google-voice-mute-callers.user.js
// ==/UserScript==

/*
 * How it works
 * - Voice rings by calling play() on an <audio> element that is never added
 *   to the page, marked gv-id="inbound_ring" ("secondary_ring" for a second
 *   call during a call). The script wraps play() and sets `muted` on those
 *   two elements only, so call audio and other sounds are untouched.
 * - The ring can start before the caller is on screen, so each ring starts
 *   muted and is unmuted as soon as the caller is known not to be muted. If
 *   no caller turns up within CONFIG.identifyMs, it rings.
 * - The incoming call card shows a contact's name, or the number if there is
 *   no contact. For contacts the number comes from Voice's screen reader
 *   announcement, "Incoming call from <name> <number>". If that is missing,
 *   the name is compared with the names saved for muted numbers.
 * - Voice's desktop notification for a call has the number as its body. For
 *   muted callers it is made silent, so it still shows but doesn't chime.
 * - Call list rows show a contact's name without the number, so those rows
 *   are matched by name. The label is an attribute plus a ::after, which adds
 *   no nodes to rows that Voice recycles as the list scrolls.
 */

(() => {
    'use strict';

    const CONFIG = {
        // How long a ring stays silent while waiting to learn who is calling.
        identifyMs: 1500,
    };

    const STORAGE_KEY = 'mutedCallers';
    const RING_IDS = ['inbound_ring', 'secondary_ring'];
    const BUTTON_CLASS = 'gvmc-toggle';
    const ROW_ATTRIBUTE = 'data-gvmc-muted';

    // Voice wraps numbers in invisible text-direction marks.
    const BIDI_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
    const PHONE = /\+?\(?\d[\d\s().-]{5,}\d/;

    const ICONS = {
        ring: 'M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z',
        muted: 'M20 18.69L7.84 6.14 5.27 3.49 4 4.76l2.8 2.8v.01c-.52.99-.8 2.16-.8 3.42v5l-2 2v1h13.73l2 2L21 19.72l-1-1.03zM12 22c1.11 0 2-.89 2-2h-4c0 1.11.89 2 2 2zm6-7.32V11c0-3.08-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68c-.15.03-.29.08-.42.12-.1.03-.2.07-.3.11h-.01c-.01 0-.01 0-.02.01-.23.09-.46.2-.68.31 0 0-.01 0-.01.01L18 14.68z',
    };

    // The mat-sys tokens are Voice's own, so the button and label follow its
    // light and dark palettes.
    const CSS = `
        .${BUTTON_CLASS} {
            display: inline-flex; flex-shrink: 0; align-items: center; gap: 6px;
            box-sizing: border-box; height: 36px; margin: 0 4px 0 12px; padding: 0 14px 0 10px;
            border: 1px solid var(--mat-sys-outline, #747775); border-radius: 18px;
            background: transparent; color: var(--mat-sys-on-surface, light-dark(#1f1f1f, #e3e3e3));
            font: 500 14px/20px "Google Sans", Roboto, Arial, sans-serif; cursor: pointer;
        }
        .${BUTTON_CLASS}:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
        .${BUTTON_CLASS}:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
        .${BUTTON_CLASS}[data-muted="true"] {
            border-color: transparent;
            background: var(--mat-sys-secondary-container, light-dark(#c2e7ff, #004a77));
            color: var(--mat-sys-on-secondary-container, light-dark(#001d35, #c2e7ff));
        }
        .${BUTTON_CLASS}[data-muted="true"]:hover { text-decoration: underline; }
        .${BUTTON_CLASS} svg { width: 18px; height: 18px; fill: currentColor; }
        gv-call-thread-list-item[${ROW_ATTRIBUTE}] .subtitle::after {
            content: "Muted";
            flex-shrink: 0; margin-inline-start: 8px; padding: 0 8px; border-radius: 8px;
            background: var(--mat-sys-secondary-container, light-dark(#c2e7ff, #004a77));
            color: var(--mat-sys-on-secondary-container, light-dark(#001d35, #c2e7ff));
            font: 500 12px/16px "Google Sans", Roboto, Arial, sans-serif;
        }
    `;

    // ---- Muted callers: { number: contact name, or '' } ----

    let mutedCallers = GM_getValue(STORAGE_KEY, {});

    const save = (callers) => {
        mutedCallers = callers;
        GM_setValue(STORAGE_KEY, callers);
    };

    GM_addValueChangeListener(STORAGE_KEY, (key, oldValue, newValue, remote) => {
        if (!remote) return;
        mutedCallers = newValue || {};
        update();
    });

    const cleanText = (node) => (node?.textContent ?? '').replace(BIDI_MARKS, '').replace(/\s+/g, ' ').trim();

    // Digits only, without the US country code, so "+1 206-987-2000" and
    // "(206) 987-2000" are the same number.
    const toKey = (phone) => phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');

    // The number, if the whole text is one.
    const numberFrom = (text) => {
        const match = PHONE.exec(text);
        return match && match[0] === text ? toKey(text) : null;
    };

    const isMutedNumber = (number) => Object.hasOwn(mutedCallers, number);
    const isMutedLabel = (text) => {
        const number = numberFrom(text);
        if (number) return isMutedNumber(number);
        return text !== '' && Object.values(mutedCallers).includes(text);
    };

    // ---- Ring ----

    const activeRings = new Map(); // ring element -> { waiting, timer }
    let announcedNumber = null;

    // Voice clears the announcement after 20 seconds, so the number is kept
    // until the ringing stops.
    const readAnnouncement = (caller) => {
        for (const region of document.querySelectorAll('[aria-live="assertive"]')) {
            const text = cleanText(region);
            const nameAt = text.indexOf(caller);
            // Skip past the name, which can contain digits of its own.
            const phone = PHONE.exec(nameAt < 0 ? text : text.slice(nameAt + caller.length));
            if (phone) announcedNumber = toKey(phone[0]);
        }
    };

    // true or false once the caller is known, null until then.
    const isCallerMuted = () => {
        const caller = cleanText(document.querySelector('gv-incoming-call .name'));
        if (!caller) return null;
        const number = numberFrom(caller);
        if (number) return isMutedNumber(number);
        readAnnouncement(caller);
        return announcedNumber ? isMutedNumber(announcedNumber) : isMutedLabel(caller);
    };

    const updateRings = () => {
        if (activeRings.size === 0) return;
        const callerMuted = isCallerMuted();
        for (const [ring, state] of activeRings) {
            ring.muted = callerMuted ?? state.waiting;
        }
    };

    const stopRing = (ring) => {
        clearTimeout(activeRings.get(ring)?.timer);
        activeRings.delete(ring);
        if (activeRings.size === 0) announcedNumber = null;
        ring.muted = false;
    };

    const watchedRings = new WeakSet();
    const startRing = (ring) => {
        stopRing(ring);
        const state = { waiting: true };
        state.timer = setTimeout(() => {
            state.waiting = false;
            updateRings();
        }, CONFIG.identifyMs);
        activeRings.set(ring, state);
        updateRings();

        if (watchedRings.has(ring)) return;
        watchedRings.add(ring);
        // The event arrives late, so the ring may already be playing again.
        ring.addEventListener('pause', () => {
            if (ring.paused) stopRing(ring);
        });
    };

    const mediaPrototype = unsafeWindow.HTMLMediaElement.prototype;
    const originalPlay = mediaPrototype.play;
    mediaPrototype.play = function play(...args) {
        if (RING_IDS.includes(this.getAttribute('gv-id'))) startRing(this);
        return originalPlay.apply(this, args);
    };

    if (unsafeWindow.Notification) {
        unsafeWindow.Notification = new Proxy(unsafeWindow.Notification, {
            construct(target, [title, options]) {
                const number = numberFrom(String(options?.body ?? '').replace(BIDI_MARKS, '').trim());
                const silence = number && isMutedNumber(number);
                return new target(title, silence ? { ...options, silent: true } : options);
            },
        });
    }

    // ---- Mute button on the open caller ----

    const createButton = () => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = BUTTON_CLASS;
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icon.setAttribute('viewBox', '0 0 24 24');
        icon.setAttribute('aria-hidden', 'true');
        icon.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
        button.append(icon, document.createElement('span'));
        button.addEventListener('click', () => {
            const { number, name } = button.dataset;
            const callers = { ...mutedCallers };
            if (isMutedNumber(number)) delete callers[number];
            else callers[number] = name;
            save(callers);
            update();
        });
        return button;
    };

    const updateHeader = () => {
        const header = document.querySelector('gv-thread-details-header .header');
        if (!header) return;
        const title = cleanText(header.querySelector('.header-title'));
        const subtitle = cleanText(header.querySelector('.secondary-text'));
        const number = numberFrom(subtitle) ?? numberFrom(title);
        const actions = header.querySelector(':scope > .action-buttons');
        let button = header.querySelector(`.${BUTTON_CLASS}`);

        // Group conversations and hidden numbers have no single number to mute.
        if (!number || !actions) {
            button?.remove();
            return;
        }

        const name = numberFrom(title) ? '' : title;
        const muted = isMutedNumber(number);
        // Keep the saved name current, since call list rows are matched by it.
        if (muted && mutedCallers[number] !== name) save({ ...mutedCallers, [number]: name });

        if (!button) {
            button = createButton();
            actions.before(button);
        }
        button.dataset.number = number;
        button.dataset.name = name;
        if (button.dataset.muted === String(muted)) return;
        button.dataset.muted = String(muted);
        button.title = muted ? 'Calls from this number ring silently. Click to unmute.' : 'Silence the ring for this number';
        button.setAttribute('aria-label', muted ? 'Muted. Unmute ringing for this number' : 'Mute ringing for this number');
        button.querySelector('path').setAttribute('d', muted ? ICONS.muted : ICONS.ring);
        button.querySelector('span').textContent = muted ? 'Muted' : 'Mute';
    };

    // ---- Label in the call list ----

    const updateRows = () => {
        for (const row of document.querySelectorAll('gv-call-thread-list-item')) {
            row.toggleAttribute(ROW_ATTRIBUTE, isMutedLabel(cleanText(row.querySelector('.participants'))));
        }
    };

    function update() {
        updateRings();
        updateHeader();
        updateRows();
    }

    const start = () => {
        const style = document.createElement('style');
        style.textContent = CSS;
        document.head.append(style);
        new MutationObserver(update).observe(document.body, { childList: true, characterData: true, subtree: true });
        update();
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
})();
