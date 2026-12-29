// ==UserScript==
// @name         YouTube Declutter
// @namespace    github.com/jcackowski/tools
// @version      0.5.0
// @description  Replaces the YouTube sidebar with You, History and your subscriptions, and hides topic chips, channel banners, the Create button and Playables.
// @author       Jay Cackowski
// @homepageURL  https://github.com/jcackowski/tools
// @supportURL   https://github.com/jcackowski/tools/issues
// @license      MIT
// @icon         https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/icon.svg
// @match        https://www.youtube.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_addValueChangeListener
// @grant        unsafeWindow
// @require      https://raw.githubusercontent.com/jcackowski/tools/settings-v1.0.0/userscripts/_shared/settings.js#sha256=6c05627aec6c4d1547713eec68cbd9ef093b7311a3c2a89abc5bc8a1a2e53ecd
// @run-at       document-start
// @inject-into  page
// @downloadURL  https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/youtube-declutter/youtube-declutter.user.js
// @updateURL    https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/youtube-declutter/youtube-declutter.user.js
// ==/UserScript==

/*
 * How it works
 * - Everything hidden is hidden with one stylesheet added before the page
 *   renders, so nothing flashes or jumps. Its rules are rebuilt whenever a
 *   setting changes.
 * - The custom sidebar is built from the data YouTube's own sidebar element
 *   holds (ytd-guide-renderer.data), which has every subscription. It sits
 *   inside that element, so it shows wherever YouTube shows its sidebar: beside
 *   the page, or in the slide-out panel on the watch page. Reading that data
 *   needs the page's own view of the element, hence @inject-into page and
 *   unsafeWindow.
 * - YouTube takes a few seconds to create its sidebar on a fresh page load, so
 *   the last list is kept in the script manager's storage and drawn at once in
 *   the same place, then handed over to the live one. This only happens where
 *   YouTube would show its sidebar beside the page, and only for the account
 *   the list was saved from.
 * - YouTube's sections are only hidden once the custom sidebar is in place. If
 *   the data can't be read, YouTube's sidebar stays.
 * - Links open through YouTube's own in-page navigation, so the page doesn't
 *   reload. Until YouTube is ready they work as ordinary links.
 * - Each feature is a setting in the script manager's menu
 *   (_shared/settings.js) and applies without a reload.
 */

(() => {
    'use strict';

    // From _shared/settings.js (@require). Taken now, before another script
    // on the page can replace the global.
    const settingsLib = globalThis.jcSettings;
    const page = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;

    const settings = settingsLib.create({
        customSidebar: { label: 'Custom Sidebar', default: true },
        hideFilterChips: { label: 'Hide topic chips above the home feed', default: true },
        hideCreateButton: { label: 'Hide the Create button', default: true },
        hideChannelBanner: { label: 'Hide channel banners', default: true },
        hidePlayablesShelf: { label: 'Hide the Playables shelf', default: true },
    }, {
        onChange: (key) => {
            updateStyle();
            if (key === 'customSidebar') updateSidebar();
        },
    });
    const on = settings.get;

    const SIDEBAR_CSS = `
ytd-guide-renderer[jc-sidebar] > :is(#sections, #footer) { display: none !important; }
#jc-sidebar {
    --jc-text: #0f0f0f;
    --jc-hover: rgba(0, 0, 0, 0.05);
    --jc-current: rgba(0, 0, 0, 0.1);
    --jc-new: #065fd4;
    padding: 12px;
    color: var(--jc-text);
    font: 400 14px/20px Roboto, Arial, sans-serif;
}
html[dark] #jc-sidebar {
    --jc-text: #f1f1f1;
    --jc-hover: rgba(255, 255, 255, 0.1);
    --jc-current: rgba(255, 255, 255, 0.2);
    --jc-new: #3ea6ff;
}
#jc-sidebar ul { margin: 0; padding: 0; list-style: none; }
#jc-sidebar a {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 36px;
    padding: 0 10px;
    border-radius: 8px;
    color: inherit;
    text-decoration: none;
}
#jc-sidebar a:hover { background: var(--jc-hover); }
#jc-sidebar a[aria-current] { background: var(--jc-current); font-weight: 500; }
#jc-sidebar a:focus-visible { outline: 2px solid var(--jc-text); outline-offset: -2px; }
#jc-sidebar :is(svg, img) { flex: none; width: 24px; height: 24px; }
#jc-sidebar img { border-radius: 50%; background: var(--jc-hover); }
#jc-sidebar svg { fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
#jc-sidebar .jc-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#jc-sidebar .jc-subscriptions { margin-top: 12px; }
#jc-sidebar .jc-new { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--jc-new); }
#jc-sidebar .jc-live { flex: none; padding: 0 5px; border-radius: 4px; background: #c00; color: #fff; font-size: 12px; font-weight: 500; line-height: 18px; }
#jc-sidebar .jc-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
#jc-sidebar-early {
    position: fixed;
    z-index: 2000;
    top: 56px;
    bottom: 0;
    left: 0;
    width: 240px;
    overflow: hidden auto;
    scrollbar-width: none;
    background: #fff;
}
html[dark] #jc-sidebar-early { background: #0f0f0f; }
@media (max-width: 1311px) {
    #jc-sidebar-early { display: none; }
}
@media (forced-colors: active) {
    #jc-sidebar a[aria-current] { outline: 1px solid; outline-offset: -1px; }
    #jc-sidebar .jc-new { background: Highlight; forced-color-adjust: none; }
}`;

    function buildCss() {
        const hidden = [
            on('hideFilterChips') && 'ytd-feed-filter-chip-bar-renderer',
            on('hideCreateButton') && 'button[aria-label="Create"]',
            on('hideChannelBanner') && '#page-header-banner',
            on('hidePlayablesShelf') && 'ytd-rich-section-renderer:has(ytd-mini-game-card-view-model)',
        ].filter(Boolean);
        return [
            hidden.length && `${hidden.join(',\n')} { display: none !important; }`,
            // The frosted backdrop behind the top bar grows to cover the chip
            // bar too. With the chips hidden it would cover the top of the
            // first row.
            on('hideFilterChips') && '#frosted-glass.with-chipbar, #frosted-glass.loading-with-chipbar { height: 56px !important; }',
            on('customSidebar') && SIDEBAR_CSS,
        ].filter(Boolean).join('\n');
    }

    const style = document.createElement('style');
    function updateStyle() {
        style.textContent = buildCss();
    }
    updateStyle();
    const addStyle = () => (document.head || document.documentElement).appendChild(style);
    if (document.documentElement) {
        addStyle();
    } else {
        new MutationObserver((_, observer) => {
            if (document.documentElement) {
                observer.disconnect();
                addStyle();
            }
        }).observe(document, { childList: true });
    }

    // --- Custom sidebar ---

    const ICONS = {
        you: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M4.5 20c.8-3.4 3.8-5 7.5-5s6.7 1.6 7.5 5'],
        history: ['M4 12a8 8 0 1 0 2.6-5.9L4 8.5', 'M4 4v4.5h4.5', 'M12 8v4.5l3 1.8'],
        subscriptions: ['M4 9.5h16v10H4z', 'M6 6.5h12', 'M8 3.5h8', 'M10.5 12v5l4-2.5z'],
    };

    const urlOf = (entry) => entry?.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url;
    const nameOf = (entry) => entry.formattedTitle?.simpleText ||
        entry.formattedTitle?.runs?.map((run) => run.text).join('') || '';

    // YouTube's navigation target for each link, by URL. Empty until the live
    // list has been read.
    const endpoints = new Map();

    function toLink(entry) {
        const url = urlOf(entry);
        endpoints.set(url, entry.navigationEndpoint);
        return {
            url,
            name: nameOf(entry),
            image: entry.thumbnail?.thumbnails?.[0]?.url || '',
            live: Boolean(entry.badges?.liveBroadcasting),
            fresh: entry.presentationStyle === 'GUIDE_ENTRY_PRESENTATION_STYLE_NEW_CONTENT',
        };
    }

    // The You, History and Subscriptions links and the channels, or null while
    // YouTube's sidebar isn't loaded, or when signed out.
    function readGuide(guide) {
        const groups = (guide?.data?.items || [])
            .flatMap((item) => item.guideSectionRenderer?.items || [])
            .map((item) => item.guideCollapsibleSectionEntryRenderer)
            .filter(Boolean);
        const groupAt = (url) => groups.find((group) => urlOf(group.headerEntry?.guideEntryRenderer) === url);
        const you = groupAt('/feed/you');
        const subscriptions = groupAt('/feed/subscriptions');
        if (!you || !subscriptions) return null;

        // Channels past the first few are nested in a "Show more" entry.
        const entriesOf = (group) => (group.sectionItems || []).flatMap((item) => {
            const more = item.guideCollapsibleEntryRenderer;
            return (more ? more.expandableItems || [] : [item]).map((entry) => entry.guideEntryRenderer);
        }).filter(Boolean);
        const channels = entriesOf(subscriptions)
            .filter((entry) => entry.navigationEndpoint?.browseEndpoint?.browseId?.startsWith('UC') && urlOf(entry));
        const history = entriesOf(you).find((entry) => urlOf(entry) === '/feed/history');
        return {
            you: toLink(you.headerEntry.guideEntryRenderer),
            history: history ? toLink(history) : null,
            subscriptions: toLink(subscriptions.headerEntry.guideEntryRenderer),
            channels: channels.map(toLink),
        };
    }

    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        return node;
    }

    function icon(paths) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        for (const d of paths) {
            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', d);
            svg.append(path);
        }
        return svg;
    }

    function avatar(channel) {
        const img = element('img');
        img.alt = '';
        img.loading = 'lazy';
        if (channel.image) img.src = channel.image;
        return img;
    }

    function link({ url, name }, picture) {
        const a = element('a');
        a.href = url;
        a.title = name;
        a.append(picture, element('span', 'jc-name', name));
        a.addEventListener('click', (event) => {
            const app = document.querySelector('ytd-app');
            const endpoint = endpoints.get(url);
            if (!app || !endpoint || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            app.dispatchEvent(new page.CustomEvent('yt-navigate', {
                bubbles: true,
                composed: true,
                detail: { endpoint },
            }));
        });
        return a;
    }

    function channelLink(channel) {
        const a = link(channel, avatar(channel));
        if (channel.live) {
            a.append(element('span', 'jc-live', 'Live'));
        } else if (channel.fresh) {
            a.append(element('span', 'jc-sr', 'New videos'), element('span', 'jc-new'));
        }
        return a;
    }

    function list(links, label) {
        const ul = element('ul');
        if (label) ul.setAttribute('aria-label', label);
        ul.append(...links.map((a) => {
            const li = element('li');
            li.append(a);
            return li;
        }));
        return ul;
    }

    function buildSidebar(data) {
        const nav = element('nav');
        nav.id = 'jc-sidebar';
        nav.setAttribute('aria-label', 'Sidebar');
        const top = [link(data.you, icon(ICONS.you))];
        if (data.history) top.push(link(data.history, icon(ICONS.history)));
        const subscriptions = element('div', 'jc-subscriptions');
        subscriptions.append(
            link(data.subscriptions, icon(ICONS.subscriptions)),
            list(data.channels.map(channelLink), 'Subscriptions'),
        );
        nav.append(list(top), subscriptions);
        return nav;
    }

    function markCurrent(nav) {
        const path = decodeURIComponent(location.pathname);
        for (const a of nav.querySelectorAll('a')) {
            const target = decodeURIComponent(a.pathname);
            const current = path === target || path.startsWith(`${target}/`);
            if (current) a.setAttribute('aria-current', 'page');
            else a.removeAttribute('aria-current');
        }
    }

    // --- Early sidebar, from the last saved list ---

    const SAVED_LIST = 'sidebar:list';
    const SAVED_OPEN = 'sidebar:open';
    // Pages where YouTube shows its sidebar beside the content. In windows
    // narrower than this it shows a strip of icons instead.
    const SIDEBAR_PAGES = /^\/(?:$|@|(?:feed|channel|c|user|results|playlist|shorts)(?:\/|$))/;
    const wideWindow = window.matchMedia('(min-width: 1312px)');
    const besideContent = () => window.top === window && wideWindow.matches && SIDEBAR_PAGES.test(location.pathname);

    const account = () => (page.ytcfg?.get?.('LOGGED_IN') && page.ytcfg.get('DATASYNC_ID')) || '';

    // Live labels go out of date fastest, so they aren't kept.
    let saved = '';
    function saveList(data) {
        const list = { ...data, channels: data.channels.map((channel) => ({ ...channel, live: false })) };
        const next = JSON.stringify({ account: account(), list });
        if (!account() || next === (saved || GM_getValue(SAVED_LIST, ''))) return;
        GM_setValue(SAVED_LIST, next);
        saved = next;
    }

    // Remembers whether the sidebar was left open or collapsed.
    const sidebarState = new MutationObserver(saveOpenState);
    function saveOpenState() {
        const app = document.querySelector('ytd-app');
        if (!app || !besideContent()) return;
        const open = app.hasAttribute('guide-persistent-and-visible');
        if (!open && !app.hasAttribute('mini-guide-visible')) return;
        if (open !== GM_getValue(SAVED_OPEN, true)) GM_setValue(SAVED_OPEN, open);
        if (!open) removeEarlySidebar();
    }
    let watchedApp = null;
    function watchOpenState() {
        const app = document.querySelector('ytd-app');
        if (!app || app === watchedApp) return;
        watchedApp = app;
        sidebarState.disconnect();
        sidebarState.observe(app, { attributeFilter: ['guide-persistent-and-visible', 'mini-guide-visible'] });
    }

    const removeEarlySidebar = () => document.getElementById('jc-sidebar-early')?.remove();
    let earlyTried = false;
    function showEarlySidebar() {
        // The page says who's signed in before its body starts.
        if (earlyTried || !document.body) return;
        earlyTried = true;
        if (!besideContent() || !GM_getValue(SAVED_OPEN, true)) return;
        let stored;
        try {
            stored = JSON.parse(GM_getValue(SAVED_LIST, ''));
        } catch {
            return;
        }
        if (!stored?.list || !stored.account || stored.account !== account()) return;
        const holder = element('div');
        holder.id = 'jc-sidebar-early';
        const nav = buildSidebar(stored.list);
        markCurrent(nav);
        holder.append(nav);
        document.body.append(holder);
        shown = JSON.stringify(stored.list);
    }

    // --- Showing the sidebar ---

    // What the sidebar shows, to rebuild it only when that changes.
    let shown = '';

    // Returns true when there's nothing left to wait for.
    function renderSidebar() {
        const guide = page.document.querySelector('ytd-guide-renderer');
        let nav = document.getElementById('jc-sidebar');
        if (!on('customSidebar')) {
            nav?.remove();
            removeEarlySidebar();
            guide?.removeAttribute('jc-sidebar');
            return true;
        }
        watchOpenState();
        const data = readGuide(guide);
        if (!data) {
            // Data without the usual groups means YouTube's own sidebar stays.
            if (guide?.data) removeEarlySidebar();
            else showEarlySidebar();
            return false;
        }
        const next = JSON.stringify(data);
        if (!nav || !guide.contains(nav) || next !== shown) {
            // Carry the scroll position and focus over to the new list.
            const scroller = nav?.parentElement === guide ? null : nav?.parentElement;
            const scrollTop = scroller?.scrollTop;
            const focused = nav?.contains(document.activeElement) && document.activeElement.getAttribute('href');
            if (!nav || next !== shown) {
                nav?.remove();
                nav = buildSidebar(data);
            }
            guide.prepend(nav);
            guide.setAttribute('jc-sidebar', '');
            removeEarlySidebar();
            if (scrollTop) guide.parentElement.scrollTop = scrollTop;
            if (focused) {
                [...nav.querySelectorAll('a')].find((a) => a.getAttribute('href') === focused)?.focus({ preventScroll: true });
            }
            shown = next;
        }
        saveList(data);
        saveOpenState();
        markCurrent(nav);
        return true;
    }

    // YouTube only creates its sidebar when it's first shown, which on the
    // watch page is when the menu button is clicked.
    let waiting = null;
    function updateSidebar() {
        if (renderSidebar()) {
            waiting?.disconnect();
            waiting = null;
        } else if (!waiting) {
            waiting = new MutationObserver(updateSidebar);
            waiting.observe(document, { childList: true, subtree: true });
        }
    }
    updateSidebar();
    document.addEventListener('yt-navigate-finish', () => {
        if (!besideContent()) removeEarlySidebar();
        updateSidebar();
    });
})();
