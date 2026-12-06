// ==UserScript==
// @name         YouTube Declutter
// @namespace    github.com/jcackowski/tools
// @version      0.3.0
// @description  Hides unused sidebar sections, banners and shelves on YouTube, expands the subscriptions list, and opens Shorts in the normal player.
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
// @require      https://raw.githubusercontent.com/jcackowski/tools/settings-v1.0.0/userscripts/_shared/settings.js#sha256=6c05627aec6c4d1547713eec68cbd9ef093b7311a3c2a89abc5bc8a1a2e53ecd
// @run-at       document-start
// @downloadURL  https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/youtube-declutter/youtube-declutter.user.js
// @updateURL    https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/youtube-declutter/youtube-declutter.user.js
// ==/UserScript==

/*
 * How it works
 * - Everything hidden is hidden with one stylesheet added before the page
 *   renders, so nothing flashes or jumps. Its rules are rebuilt whenever a
 *   setting changes.
 * - Sidebar sections have no titles in the page, so each one is picked by a
 *   link it contains rather than by its position.
 * - YouTube only renders the rest of the subscriptions list after "Show more"
 *   is clicked, so the script clicks it once the sidebar appears. The sidebar
 *   stays in place while you browse, so this happens once per page load, and
 *   again if the setting is turned on.
 * - Shorts are sent to /watch?v=<id> through YouTube's own in-page
 *   navigation, both when a Shorts link is followed and when a Shorts page is
 *   opened directly. A full page load of /watch?v=<id> can't be used: when
 *   signed in, YouTube redirects it back to /shorts/<id>.
 * - Each feature is a setting in the script manager's menu
 *   (_shared/settings.js) and applies without a reload.
 */

(() => {
    'use strict';

    // From _shared/settings.js (@require). Taken now, before another script
    // on the page can replace the global.
    const settingsLib = globalThis.jcSettings;

    const CONFIG = {
        // Links kept in the "You" sidebar section when "Trim the You section"
        // is on; every other entry, including "Show more", is hidden.
        youSectionKeep: ['/feed/history'],
    };

    const settings = settingsLib.create({
        hideHomeAndShortsSection: { label: 'Hide Home and Shorts in the sidebar', default: true },
        hideMoreFromYouTubeSection: { label: 'Hide More from YouTube in the sidebar', default: true },
        hideExploreSection: { label: 'Hide Explore in the sidebar', default: true },
        hideReportHistorySection: { label: 'Hide Report history in the sidebar', default: true },
        trimYouSection: { label: 'Trim the You section to History', default: true },
        expandSubscriptions: { label: 'Expand the subscriptions list', default: true },
        hideSidebarFooter: { label: 'Hide the sidebar footer', default: true },
        hideFilterChips: { label: 'Hide topic chips above the home feed', default: true },
        hideCreateButton: { label: 'Hide the Create button', default: true },
        hideChannelBanner: { label: 'Hide channel banners', default: true },
        hidePlayablesShelf: { label: 'Hide the Playables shelf', default: true },
        hideEngagementPanelScrim: { label: 'Stop dimming behind side panels', default: true },
        redirectShorts: { label: 'Open Shorts in the normal player', default: true },
    }, {
        onChange: (key, value) => {
            updateStyle();
            if (key === 'expandSubscriptions' && value) expandSubscriptions();
        },
    });
    const on = settings.get;

    const SHORTS_ID = /^\/shorts\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/;
    const watchEndpoint = (videoId) => ({
        commandMetadata: { webCommandMetadata: { url: `/watch?v=${videoId}`, webPageType: 'WEB_PAGE_TYPE_WATCH', rootVe: 3832 } },
        watchEndpoint: { videoId },
    });

    // A Shorts page loaded in full (a new tab, a typed address, a reload):
    // change the address to the watch page before YouTube's app reads it.
    // Back/forward is left alone, as below.
    {
        const videoId = location.pathname.match(SHORTS_ID)?.[1];
        const navType = performance.getEntriesByType('navigation')[0]?.type;
        if (videoId && navType !== 'back_forward' && on('redirectShorts')) {
            const query = location.search.slice(1);
            history.replaceState(history.state, '', `/watch?v=${videoId}${query ? `&${query}` : ''}${location.hash}`);
        }
    }

    // Links to a Short: swap the target for the watch page before YouTube
    // acts on it.
    document.addEventListener('yt-navigate', (event) => {
        if (!on('redirectShorts')) return;
        const endpoint = event.detail?.endpoint;
        const videoId = endpoint?.reelWatchEndpoint?.videoId ||
            endpoint?.commandMetadata?.webCommandMetadata?.url?.match(SHORTS_ID)?.[1];
        if (videoId) event.detail.endpoint = watchEndpoint(videoId);
    }, true);

    // A Shorts page that was opened directly. Back/forward onto one is left
    // alone so Back doesn't bounce straight to the watch page again.
    let fromHistory = false;
    window.addEventListener('popstate', () => { fromHistory = true; });
    document.addEventListener('yt-navigate-finish', () => {
        const videoId = location.pathname.match(SHORTS_ID)?.[1];
        if (videoId && !fromHistory && on('redirectShorts')) {
            document.querySelector('ytd-app')?.dispatchEvent(new CustomEvent('yt-navigate', {
                bubbles: true,
                composed: true,
                detail: { endpoint: watchEndpoint(videoId) },
            }));
        }
        fromHistory = false;
    });

    const section = (href) => `ytd-guide-section-renderer:has(a[href="${href}"])`;
    const hasLink = (hrefs) => `:has(${hrefs.map(href => `a[href="${href}"]`).join(', ')})`;

    function buildCss() {
        const hidden = [
            on('hideHomeAndShortsSection') && section('/'),
            on('hideMoreFromYouTubeSection') && `ytd-guide-section-renderer${hasLink(['/premium', '/labs'])}`,
            on('hideExploreSection') && section('/feed/storefront'),
            on('hideReportHistorySection') && section('/reporthistory'),
            on('trimYouSection') && `${section('/feed/you')} #section-items > *` +
                (CONFIG.youSectionKeep.length ? `:not(${hasLink(CONFIG.youSectionKeep)})` : ''),
            on('hideSidebarFooter') && 'ytd-guide-renderer #footer',
            on('hideFilterChips') && 'ytd-feed-filter-chip-bar-renderer',
            on('hideCreateButton') && 'button[aria-label="Create"]',
            on('hideChannelBanner') && '#page-header-banner',
            on('hidePlayablesShelf') && 'ytd-rich-section-renderer:has(ytd-mini-game-card-view-model)',
            on('hideEngagementPanelScrim') && '#engagement-panel-scrim',
        ].filter(Boolean);
        const extra = [
            // The frosted backdrop behind the top bar grows to cover the chip
            // bar too. With the chips hidden it would cover the top of the
            // first row.
            on('hideFilterChips') && '#frosted-glass.with-chipbar, #frosted-glass.loading-with-chipbar { height: 56px !important; }',
        ].filter(Boolean);
        return [hidden.length && `${hidden.join(',\n')} { display: none !important; }`, ...extra].filter(Boolean).join('\n');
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

    const EXPANDER = `${section('/feed/subscriptions')} ytd-guide-collapsible-entry-renderer:not([expanded]) > #expander-item`;
    function expandSubscriptions() {
        const expand = () => {
            const expander = document.querySelector(EXPANDER);
            if (!expander) return false;
            expander.click();
            return true;
        };
        if (!expand()) {
            new MutationObserver((_, observer) => {
                if (expand() || !on('expandSubscriptions')) observer.disconnect();
            }).observe(document, { childList: true, subtree: true });
        }
    }
    if (on('expandSubscriptions')) expandSubscriptions();
})();
