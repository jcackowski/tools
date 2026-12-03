/*
 * context-menu.js 1.1.0
 * Shared right-click menu for the userscripts in github.com/jcackowski/tools. MIT license.
 *
 * Load it with @require pointing at a tagged release, for example
 *   https://raw.githubusercontent.com/jcackowski/tools/context-menu-v1.1.0/userscripts/_shared/context-menu.js#sha256=<hex>
 * then take a reference straight away, before another script on the page can
 * replace the global with a different version:
 *   const contextMenu = globalThis.jcContextMenu;
 *
 * contextMenu.attach({ label, resolve, items, theme, hint })
 *   Shows this menu instead of the browser's on right-click wherever resolve
 *   finds something. Right-clicking again outside it while it is open (or
 *   pressing the menu key again) closes it and lets the right-click through
 *   to the page, which opens the browser's menu, or the site's own where it
 *   has one. A right-click on the menu itself is ignored.
 *   - label    accessible name of the menu, e.g. 'Video' (required)
 *   - resolve  (contextmenu event) => context, or null to leave the browser's
 *              menu alone. Called on every right-click. (required)
 *   - items    [{ label, onSelect(context) }] (required)
 *   - theme    'light' (default), 'dark', or a function returning one; a
 *              function is called each time the menu opens
 *   - hint     line shown under the items, default 'Right-click again for
 *              the browser menu.'; change it where the site has its own menu
 *   Returns a function that detaches the menu again.
 *
 * Keyboard (WAI-ARIA APG menu pattern): the first item is focused on open;
 * Up/Down move with wrapping, Home/End jump; Enter or Space choose; Escape
 * and Tab close and return focus to where it was.
 *
 * Markup is built with DOM calls because some sites (YouTube) enforce Trusted
 * Types, which blocks innerHTML.
 */

(() => {
    'use strict';

    const VERSION = '1.1.0';
    const PREFIX = 'jcm';
    const ROOT = `div.${PREFIX}-root.${PREFIX}-root:not(#${PREFIX}-a):not(#${PREFIX}-b)`;
    const STYLE_ID = `${PREFIX}-style-${VERSION}`;
    const DEFAULT_HINT = 'Right-click again for the browser menu.';
    const EDGE = 8;

    // The :not(#id) parts add ID-level specificity, so page styles can't
    // outrank these !important declarations without heavier selectors.
    // Colours match notifications.js. Contrast, computed: text 11.85:1 or
    // more, hint 6.69:1 or more, focus ring 8.71:1 or more against what's
    // behind it, in both themes.
    const CSS = `
        ${ROOT} {
            --jcm-fg: #0f0f0f; --jcm-bg: #ffffff; --jcm-muted: #5c5c5c; --jcm-focus: #0f0f0f;
            --jcm-border: rgba(0, 0, 0, 0.2); --jcm-active: rgba(128, 128, 128, 0.15);
            position: fixed !important; z-index: 2147483647 !important; box-sizing: border-box !important;
            min-width: 200px !important; max-width: calc(100vw - ${EDGE * 2}px) !important;
            margin: 0 !important; padding: 6px !important;
            border: 1px solid var(--jcm-border) !important; border-radius: 12px !important;
            background: var(--jcm-bg) !important; color: var(--jcm-fg) !important;
            box-shadow: 0 12px 40px rgba(0, 0, 0, 0.35) !important;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;
            font-size: 14px !important; font-weight: 400 !important; line-height: 1.4 !important;
            text-align: left !important;
        }
        ${ROOT}[data-theme="dark"] {
            --jcm-fg: #f1f1f1; --jcm-bg: #212121; --jcm-muted: #aaaaaa; --jcm-focus: #7ee787;
            --jcm-border: rgba(255, 255, 255, 0.2);
        }
        ${ROOT} [role="menu"] { display: flex !important; flex-direction: column !important; gap: 2px !important; }
        ${ROOT} button {
            display: block !important; box-sizing: border-box !important; width: 100% !important;
            min-height: 36px !important; margin: 0 !important; padding: 8px 12px !important;
            border: 0 !important; border-radius: 8px !important;
            background: transparent none !important; color: inherit !important; cursor: pointer !important;
            font: inherit !important; font-weight: 600 !important; text-align: left !important;
        }
        ${ROOT} button:focus {
            background-color: var(--jcm-active) !important;
            outline: 2px solid var(--jcm-focus) !important; outline-offset: -2px !important;
        }
        ${ROOT} .${PREFIX}-hint {
            margin: 4px 0 0 !important; padding: 6px 12px 2px !important;
            border-top: 1px solid var(--jcm-border) !important;
            color: var(--jcm-muted) !important; font: inherit !important; font-size: 12px !important;
        }
        @media (prefers-reduced-motion: no-preference) {
            ${ROOT} { animation: ${PREFIX}-open-${VERSION.replace(/\./g, '-')} 120ms ease-out !important; }
        }
        @keyframes ${PREFIX}-open-${VERSION.replace(/\./g, '-')} {
            from { opacity: 0; transform: scale(0.96); }
        }
        @media (forced-colors: active) {
            ${ROOT} { border-color: CanvasText !important; }
            ${ROOT} button:focus { outline-color: Highlight !important; }
        }
    `;

    const addStyle = () => {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = CSS;
        (document.head || document.documentElement).append(style);
    };

    const menus = [];
    let open = null; // { root, buttons, opener }
    // Set when a right-button press closes the menu, so the right-click it
    // becomes opens the browser's menu instead of this one again.
    let passThrough = false;
    let count = 0;

    const close = ({ restoreFocus = true } = {}) => {
        if (!open) return;
        const { root, opener } = open;
        open = null;
        root.remove();
        if (restoreFocus && opener && opener.isConnected && typeof opener.focus === 'function') {
            opener.focus({ preventScroll: true });
        }
    };

    // Opens at the pointer, flipped to stay on screen. Opened from the
    // keyboard there is no pointer position, so it opens below the element.
    const place = (root, event) => {
        const fromPointer = event.button === 2 && (event.clientX !== 0 || event.clientY !== 0);
        let x = event.clientX;
        let y = event.clientY;
        if (!fromPointer) {
            const box = event.target.getBoundingClientRect();
            x = Math.max(EDGE, box.left);
            y = Math.min(box.bottom, innerHeight - EDGE);
        }
        // Measured at the top-left corner, where it has its full width, from
        // computed sizes, which ignore the opening animation's scale and
        // aren't rounded down. The width is then fixed so text can't rewrap
        // near the right edge.
        root.style.setProperty('left', '0px', 'important');
        root.style.setProperty('top', '0px', 'important');
        const size = getComputedStyle(root);
        const width = Math.ceil(parseFloat(size.width));
        const height = Math.ceil(parseFloat(size.height));
        root.style.setProperty('width', `${width}px`, 'important');
        const left = x + width > innerWidth - EDGE ? Math.max(EDGE, x - width) : x;
        const top = y + height > innerHeight - EDGE ? Math.max(EDGE, y - height) : y;
        root.style.setProperty('left', `${left}px`, 'important');
        root.style.setProperty('top', `${top}px`, 'important');
        root.style.setProperty('transform-origin', `${x - left}px ${y - top}px`, 'important');
    };

    const show = (menuConfig, context, event) => {
        addStyle();
        const id = `${PREFIX}-${++count}`;
        const theme = typeof menuConfig.theme === 'function' ? menuConfig.theme() : menuConfig.theme;

        const root = document.createElement('div');
        root.className = `${PREFIX}-root`;
        root.dataset.theme = theme === 'dark' ? 'dark' : 'light';

        const menu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', menuConfig.label);
        menu.setAttribute('aria-describedby', `${id}-hint`);

        const buttons = menuConfig.items.map((item) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('role', 'menuitem');
            button.tabIndex = -1;
            button.textContent = item.label;
            button.addEventListener('click', () => {
                close();
                item.onSelect(context);
            });
            return button;
        });
        menu.append(...buttons);
        // Pointer and keyboard share one highlight: the focused item.
        menu.addEventListener('pointermove', (moveEvent) => {
            const button = moveEvent.target instanceof Element ? moveEvent.target.closest('button') : null;
            if (button && document.activeElement !== button) button.focus({ preventScroll: true });
        });

        const hint = document.createElement('p');
        hint.id = `${id}-hint`;
        hint.className = `${PREFIX}-hint`;
        hint.textContent = menuConfig.hint;

        root.append(menu, hint);
        root.addEventListener('focusout', (focusEvent) => {
            if (open?.root === root && !root.contains(focusEvent.relatedTarget)) close({ restoreFocus: false });
        });
        document.body.append(root);
        place(root, event);

        open = { root, buttons, opener: document.activeElement };
        buttons[0].focus({ preventScroll: true });
    };

    // ------------------------------------------------------------- listeners

    // All on window at capture, so they run before the page's own handlers.
    window.addEventListener('contextmenu', (event) => {
        if (passThrough) {
            passThrough = false;
            return;
        }
        if (open) {
            // A mouse right-click on the menu itself is ignored; anywhere
            // else, or from the keyboard, it goes through to the page.
            const onMenu = event.target instanceof Node && open.root.contains(event.target);
            if (onMenu && event.button === 2 && (event.clientX !== 0 || event.clientY !== 0)) {
                event.preventDefault();
                return;
            }
            close();
            return;
        }
        if (!(event.target instanceof Element)) return;
        for (const menuConfig of menus) {
            const context = menuConfig.resolve(event);
            if (context === null || context === undefined) continue;
            event.preventDefault();
            event.stopImmediatePropagation();
            show(menuConfig, context, event);
            return;
        }
    }, true);

    window.addEventListener('pointerdown', (event) => {
        if (!open) {
            passThrough = false;
            return;
        }
        if (event.target instanceof Node && open.root.contains(event.target)) return;
        passThrough = event.button === 2;
        close({ restoreFocus: false });
    }, true);

    // Page keyboard shortcuts are kept away from the open menu. Default
    // actions still run, so Enter and Space still press the focused item.
    const MOVES = { ArrowDown: 1, ArrowUp: -1 };
    window.addEventListener('keydown', (event) => {
        if (!open) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopImmediatePropagation();
            close();
            return;
        }
        if (!(event.target instanceof Node) || !open.root.contains(event.target)) return;
        event.stopImmediatePropagation();
        const { buttons } = open;
        const index = buttons.indexOf(document.activeElement);
        let next = null;
        if (event.key in MOVES) next = (index + MOVES[event.key] + buttons.length) % buttons.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = buttons.length - 1;
        else if (event.key === 'Tab') {
            event.preventDefault();
            close();
            return;
        }
        if (next !== null) {
            event.preventDefault();
            buttons[next].focus({ preventScroll: true });
        }
    }, true);
    for (const type of ['keyup', 'keypress']) {
        window.addEventListener(type, (event) => {
            if (open && event.target instanceof Node && open.root.contains(event.target)) event.stopImmediatePropagation();
        }, true);
    }

    // The menu is placed against the page as it was when it opened, so it
    // closes when anything scrolls. Blur and resize are the window's own (a
    // capturing blur listener would also hear every element losing focus).
    window.addEventListener('scroll', () => close({ restoreFocus: false }), true);
    window.addEventListener('resize', () => close({ restoreFocus: false }));
    window.addEventListener('blur', () => close({ restoreFocus: false }));

    const attach = ({ label, resolve, items, theme = 'light', hint = DEFAULT_HINT }) => {
        const menuConfig = { label, resolve, items, theme, hint };
        menus.push(menuConfig);
        return () => {
            const index = menus.indexOf(menuConfig);
            if (index !== -1) menus.splice(index, 1);
            if (open) close({ restoreFocus: false });
        };
    };

    globalThis.jcContextMenu = Object.freeze({ version: VERSION, attach });
})();
