// ==UserScript==
// @name         Google Fi Calls Panel
// @namespace    github.com/jcackowski/tools
// @version      0.2.0
// @description  Adds Google Fi's web calls and voicemail to Google Messages as a side panel, so texts and calls share one tab.
// @author       Jay Cackowski
// @homepageURL  https://github.com/jcackowski/tools
// @supportURL   https://github.com/jcackowski/tools/issues
// @license      MIT
// @icon         https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/icon.svg
// @match        https://messages.google.com/web/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @noframes
// @downloadURL  https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/google-fi-calls-panel/google-fi-calls-panel.user.js
// @updateURL    https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/google-fi-calls-panel/google-fi-calls-panel.user.js
// ==/UserScript==

/*
 * How it works
 * - The panel is Google's own calls page, /fiwebcalls/calls, in an iframe. It
 *   shares an origin with Messages, so the script can read its DOM.
 * - The iframe is created once and never moved, removed or display:none, any
 *   of which could drop a call. Closing the panel only makes it invisible.
 * - Messages makes room through a margin on its main area. Its layout follows
 *   the window width rather than the space left over, so when there isn't room
 *   for both, the panel lies over Messages instead.
 * - Messages' own call button and menu links open the calls page with
 *   window.open(), using the window name "Fi Webcalls". The script sends those
 *   URLs to the panel. The call button puts the number in the URL hash, and
 *   the calls page asks before calling it.
 * - The calls page adds an element for an incoming call and another for a call
 *   in progress, and removes them afterwards. An incoming call opens the panel
 *   and puts the calls page's title, which names the caller, on the tab.
 * - The calls page's header is hidden, and its menu and audio settings buttons
 *   are replaced by ones in the Messages header that click the originals. If
 *   the originals can't be found, the header stays.
 * - The calls page has its own warning against closing the tab during a call,
 *   which also works from inside the iframe.
 */

(() => {
    'use strict';

    const CONFIG = {
        defaultWidth: 400,
        // Double-clicking the panel's edge switches between this and the default.
        wideWidth: 600,
        minWidth: 320,
        maxWidth: 800,
        // Space Messages keeps for itself before the panel lies over it instead.
        minMessagesWidth: 680,
        keyboardStep: 20,
    };

    const CALLS_WINDOW_NAME = 'Fi Webcalls';
    const INCOMING = 'mw-voip-incoming-call-panel';
    const IN_CALL = 'mw-voip-in-call-panel';
    const CONVERSATIONS_PATH = /^\/web\/(?:u\/\d+\/)?conversations(?:\/|$)/;
    const CALLS_PATH = /^\/fiwebcalls(?:\/|$)/;
    // The buttons in the calls page's header, and what each one opens.
    const CALLS_MENU = 'mw-fi-branded-header .menu button';
    const CALLS_MENU_POPUP = 'mw-fi-nav-drawer nav';
    const CALLS_AUDIO = 'mw-fi-branded-header .right-aligned > button';
    const CALLS_AUDIO_POPUP = '.call-audio-controls-container';
    const PHONE_ICON = 'M20.01 15.38c-1.23 0-2.42-.2-3.53-.56a.977.977 0 0 0-1.01.24l-1.57 1.97c-2.83-1.35-5.48-3.9-6.89-6.83l1.95-1.66c.27-.28.35-.67.24-1.02-.37-1.11-.56-2.3-.56-3.53 0-.54-.45-.99-.99-.99H4.19C3.65 3 3 3.24 3 3.99 3 13.28 10.73 21 20.01 21c.71 0 .99-.63.99-1.18v-3.45c0-.54-.45-.99-.99-.99z';
    const MENU_ICON = 'M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z';
    const AUDIO_ICON = 'M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z';

    // Messages marks its dark theme with a class on <body>.
    // Its layers go up to 102 for a conversation and 105 for its menu.
    const CSS = `
        body {
            --gfcp-surface: #fff; --gfcp-text: #1f1f1f; --gfcp-icon: #5f6368;
            --gfcp-line: #dadce0; --gfcp-grip: #747775; --gfcp-accent: #0b57d0;
            --gfcp-selected: #d3e3fd; --gfcp-on-selected: #041e49; --gfcp-live: #146c2e;
        }
        body.dark-theme {
            --gfcp-surface: #202124; --gfcp-text: #e3e3e3; --gfcp-icon: #dadce0;
            --gfcp-line: #3c4043; --gfcp-grip: #9aa0a6; --gfcp-accent: #a8c7fa;
            --gfcp-selected: #004a77; --gfcp-on-selected: #c2e7ff; --gfcp-live: #6dd58c;
        }
        body.gfcp-docked main.content-container { width: auto; margin-inline-end: var(--gfcp-width); }
        .gfcp-panel {
            position: fixed; z-index: 104; inset: var(--gfcp-top, 64px) 0 0 auto;
            box-sizing: border-box; display: flex; width: var(--gfcp-width);
            background: var(--gfcp-surface); color: var(--gfcp-text);
            font: 400 14px/20px "Google Sans", Roboto, Arial, sans-serif;
        }
        .gfcp-panel[data-open="false"] { visibility: hidden; }
        .gfcp-panel iframe { flex: 1; min-width: 0; border: 0; }
        .gfcp-panel[data-resizing] iframe { pointer-events: none; }
        .gfcp-resize {
            position: relative; flex: none; width: 12px; cursor: col-resize; touch-action: none;
            border-inline-start: 1px solid var(--gfcp-line);
        }
        .gfcp-resize::after {
            content: ""; position: absolute; inset: calc(50% - 20px) 3px auto; width: 4px; height: 40px;
            border-radius: 2px; background: var(--gfcp-grip);
        }
        .gfcp-resize:hover::after, .gfcp-panel[data-resizing] .gfcp-resize::after { background: var(--gfcp-accent); }
        .gfcp-resize:focus-visible { outline: 2px solid var(--gfcp-accent); outline-offset: -2px; }
        .gfcp-notice { flex: 1; padding: 32px 24px; }
        .gfcp-notice p { margin: 0 0 16px; }
        .gfcp-notice a { color: var(--gfcp-accent); }
        .gfcp-notice a:focus-visible { outline: 2px solid var(--gfcp-accent); outline-offset: 2px; }
        .gfcp-panel [hidden] { display: none; }
        .gfcp-button {
            position: relative; flex: none; display: grid; place-items: center;
            width: 40px; height: 40px; margin: 0 4px; padding: 0; border: 0; border-radius: 50%;
            background: transparent; color: var(--gfcp-icon); cursor: pointer;
        }
        .gfcp-button:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
        .gfcp-button[aria-expanded="true"] { background: var(--gfcp-selected); color: var(--gfcp-on-selected); }
        .gfcp-button:focus-visible { outline: 2px solid var(--gfcp-accent); outline-offset: 2px; }
        .gfcp-button svg { width: 24px; height: 24px; fill: currentColor; }
        .gfcp-button[data-live]::after {
            content: ""; position: absolute; top: 2px; right: 2px; width: 10px; height: 10px;
            border: 2px solid var(--gfcp-surface); border-radius: 50%; background: var(--gfcp-live);
        }
        .gfcp-button[hidden] { display: none; }
    `;

    // Added to the calls page. The header's own menu drawer sits beside it in
    // the same parent, and the audio settings open below their hidden button.
    const FRAME_CSS = `
        .gfcp-no-header mw-fi-branded-header {
            position: absolute; inset: 0 0 auto; height: 0; overflow: hidden; visibility: hidden;
        }
    `;

    const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

    let open = GM_getValue('open', true);
    let width = GM_getValue('width', CONFIG.defaultWidth);
    let ringing = false;
    let live = false; // ringing or in a call
    let canMoveButtons = false; // the calls page has the buttons to stand in for

    const setOpen = (value, { remember = true } = {}) => {
        open = value;
        if (remember) GM_setValue('open', open);
        update();
    };

    // ---- Panel ----

    let panel, frame, notice, handle;
    let callsUrl = '';

    // The account number in the address, when several accounts are signed in.
    const buildCallsUrl = () => {
        const account = /^\/web\/u\/(\d+)\//.exec(location.pathname)?.[1]
            ?? new URLSearchParams(location.search).get('authuser');
        const prefix = /^[1-9]\d*$/.test(account ?? '') ? `/u/${account}` : '';
        return `${location.origin}/fiwebcalls${prefix}/calls`;
    };

    const createPanel = () => {
        callsUrl = buildCallsUrl();

        panel = document.createElement('section');
        panel.className = 'gfcp-panel';
        panel.id = 'gfcp-panel';
        panel.setAttribute('aria-label', 'Calls');

        handle = document.createElement('div');
        handle.className = 'gfcp-resize';
        handle.tabIndex = 0;
        handle.title = 'Drag to resize, or double-click to switch between normal and wide';
        handle.setAttribute('role', 'separator');
        handle.setAttribute('aria-orientation', 'vertical');
        handle.setAttribute('aria-label', 'Resize calls panel');
        handle.setAttribute('aria-controls', panel.id);
        addResizing();

        frame = document.createElement('iframe');
        frame.title = 'Google Fi calls and voicemail';
        frame.addEventListener('load', onFrameLoad);

        notice = document.createElement('div');
        notice.className = 'gfcp-notice';
        notice.hidden = true;
        const text = document.createElement('p');
        text.textContent = 'Calls can’t be shown here. You may need to sign in to Google Fi first, then reload this page.';
        const link = document.createElement('a');
        link.href = callsUrl;
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = 'Open calls in a new tab';
        notice.append(text, link);

        panel.append(handle, frame, notice);
        updateSize();
        document.body.append(panel);
        frame.src = callsUrl;
    };

    // The frame's window while it shows the calls page. null if it has gone
    // elsewhere, such as to a sign-in page, which may be another origin.
    const callsWindow = () => {
        try {
            const view = frame.contentWindow;
            return CALLS_PATH.test(view.location.pathname) ? view : null;
        } catch {
            return null;
        }
    };

    const onFrameLoad = () => {
        const view = callsWindow();
        frame.hidden = !view;
        notice.hidden = Boolean(view);
        if (view) {
            const style = view.document.createElement('style');
            style.textContent = FRAME_CSS;
            view.document.head.append(style);
            new view.MutationObserver(updateFromFrame).observe(view.document, { childList: true, subtree: true });
        }
        updateFromFrame();
    };

    const updateFromFrame = () => {
        const calls = callsWindow()?.document;
        const couldMoveButtons = canMoveButtons;
        canMoveButtons = Boolean(calls?.querySelector(CALLS_MENU) && calls.querySelector(CALLS_AUDIO));
        calls?.documentElement.classList.toggle('gfcp-no-header', canMoveButtons);

        const wasRinging = ringing;
        const wasLive = live;
        ringing = Boolean(calls?.querySelector(INCOMING));
        live = ringing || Boolean(calls?.querySelector(IN_CALL));
        // Not remembered, so a call doesn't change how the next visit starts.
        if (ringing && !wasRinging && !open) setOpen(true, { remember: false });
        else if (live !== wasLive || canMoveButtons !== couldMoveButtons) update();
        updateTitle();
    };

    // ---- Tab title ----

    let ownTitle = null; // Messages' title, while the calls page's is shown
    let shownTitle = null;

    const updateTitle = () => {
        if (ringing) {
            const callTitle = callsWindow()?.document.title;
            if (!callTitle || document.title === callTitle) return;
            // Messages can change its title during the ring, so keep the latest.
            if (document.title !== shownTitle) ownTitle = document.title;
            shownTitle = callTitle;
            document.title = callTitle;
        } else if (ownTitle !== null) {
            if (document.title === shownTitle) document.title = ownTitle;
            ownTitle = null;
            shownTitle = null;
        }
    };

    // ---- Size ----

    const roomBeside = () => innerWidth - CONFIG.minMessagesWidth;
    const isDocked = () => roomBeside() >= CONFIG.minWidth;
    const widthLimits = () => {
        const max = Math.min(CONFIG.maxWidth, isDocked() ? roomBeside() : innerWidth);
        return { min: Math.min(CONFIG.minWidth, max), max };
    };

    const updateSize = () => {
        const { min, max } = widthLimits();
        const shown = clamp(width, min, max);
        document.body.style.setProperty('--gfcp-width', `${shown}px`);
        handle.setAttribute('aria-valuemin', min);
        handle.setAttribute('aria-valuemax', max);
        handle.setAttribute('aria-valuenow', shown);
        handle.setAttribute('aria-valuetext', `${shown} pixels wide`);
        return shown;
    };

    const setWidth = (value) => {
        const { min, max } = widthLimits();
        width = Math.round(clamp(value, min, max));
        updateSize();
    };
    const saveWidth = () => GM_setValue('width', width);

    function addResizing() {
        let startX = 0;
        let startWidth = 0;

        handle.addEventListener('pointerdown', (event) => {
            if (event.button !== 0) return;
            startX = event.clientX;
            startWidth = updateSize();
            handle.setPointerCapture(event.pointerId);
            panel.toggleAttribute('data-resizing', true);
        });
        handle.addEventListener('pointermove', (event) => {
            if (panel.hasAttribute('data-resizing') && event.clientX !== startX) {
                setWidth(startWidth + startX - event.clientX);
            }
        });
        handle.addEventListener('lostpointercapture', () => {
            panel.removeAttribute('data-resizing');
            saveWidth();
        });
        handle.addEventListener('dblclick', () => {
            setWidth(updateSize() < CONFIG.wideWidth ? CONFIG.wideWidth : CONFIG.defaultWidth);
            saveWidth();
        });
        handle.addEventListener('keydown', (event) => {
            const { min, max } = widthLimits();
            const current = updateSize();
            const target = {
                ArrowLeft: current + CONFIG.keyboardStep,
                ArrowRight: current - CONFIG.keyboardStep,
                Home: min,
                End: max,
            }[event.key];
            if (target === undefined) return;
            event.preventDefault();
            setWidth(target);
            saveWidth();
        });
    }

    // ---- Buttons in the Messages header ----

    const createButton = (iconPath, onClick) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'gfcp-button';
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icon.setAttribute('viewBox', '0 0 24 24');
        icon.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', iconPath);
        icon.append(path);
        button.append(icon);
        button.addEventListener('click', onClick);
        return button;
    };

    const toggle = createButton(PHONE_ICON, () => setOpen(!open));
    toggle.setAttribute('aria-controls', 'gfcp-panel');

    const createStandIn = (iconPath, label, selector, popup) => {
        const button = createButton(iconPath, () => {
            const view = callsWindow();
            if (!view) return;
            const calls = view.document;
            const wasOpen = Boolean(calls.querySelector(popup));
            // The calls page closes both on Escape, but not on a click out here.
            if (calls.querySelector(`${CALLS_MENU_POPUP}, ${CALLS_AUDIO_POPUP}`)) {
                calls.body.dispatchEvent(new view.KeyboardEvent('keydown', {
                    key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true,
                }));
            }
            if (wasOpen) return;
            frame.focus();
            calls.querySelector(selector)?.click();
        });
        button.title = label;
        button.setAttribute('aria-label', label);
        return button;
    };
    const standIns = [
        createStandIn(MENU_ICON, 'Calls menu', CALLS_MENU, CALLS_MENU_POPUP),
        createStandIn(AUDIO_ICON, 'Call audio settings', CALLS_AUDIO, CALLS_AUDIO_POPUP),
    ];
    const headerButtons = [...standIns, toggle];

    const setAttribute = (element, name, value) => {
        if (element.getAttribute(name) !== value) element.setAttribute(name, value);
    };

    // ---- Keeping up with the page ----

    function update() {
        // A call in progress stays reachable on Messages' other pages.
        const available = CONVERSATIONS_PATH.test(location.pathname) || live;
        if (available && !panel) createPanel();
        if (!panel) return;

        const shown = available && open;
        setAttribute(panel, 'data-open', String(shown));
        document.body.classList.toggle('gfcp-docked', shown && isDocked());

        const header = document.querySelector('mw-branded-header');
        const account = header?.querySelector('mw-accountswitcher');
        if (!available || !account) {
            for (const button of headerButtons) button.remove();
        } else if (toggle.nextElementSibling !== account || standIns.some((button) => !button.isConnected)) {
            account.before(...headerButtons);
        }
        for (const button of standIns) button.hidden = !(shown && canMoveButtons);
        if (header) {
            const top = `${Math.round(header.getBoundingClientRect().bottom)}px`;
            if (panel.style.getPropertyValue('--gfcp-top') !== top) panel.style.setProperty('--gfcp-top', top);
        }
        setAttribute(toggle, 'aria-expanded', String(shown));
        setAttribute(toggle, 'aria-label', live ? 'Calls, call in progress' : 'Calls');
        setAttribute(toggle, 'title', shown ? 'Hide calls' : 'Show calls');
        toggle.toggleAttribute('data-live', live);
    }

    // ---- Messages' own links to the calls page ----

    const showInPanel = (url) => {
        const view = callsWindow();
        if (view && view.document.readyState === 'complete') {
            // Navigates inside the calls page, as its back button would. A
            // plain URL change would reload it from any page but /calls.
            view.history.pushState(null, '', url);
            view.dispatchEvent(new view.PopStateEvent('popstate', { state: null }));
        } else {
            frame.src = url;
        }
        setOpen(true);
        frame.focus();
        return frame.contentWindow;
    };

    const page = unsafeWindow;
    const originalOpen = page.open;
    page.open = function open(url, name, ...rest) {
        if (name === CALLS_WINDOW_NAME && panel && !frame.hidden) {
            const target = new URL(url, location.href);
            if (target.origin === location.origin && CALLS_PATH.test(target.pathname)) {
                return showInPanel(target.href);
            }
        }
        return originalOpen.call(this, url, name, ...rest);
    };

    // ---- Start ----

    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    new MutationObserver(update).observe(document.body, { childList: true, subtree: true });
    new MutationObserver(updateTitle).observe(document.head, { childList: true, subtree: true, characterData: true });
    addEventListener('resize', () => {
        if (!panel) return;
        updateSize();
        update();
    });
    update();
})();
