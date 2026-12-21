// ==UserScript==
// @name         Facebook Declutter
// @namespace    github.com/jcackowski/tools
// @version      0.8.0
// @description  Collapses sponsored posts, Reels carousels and posts from Pages you don't follow in the Facebook feed to a thin bar you can click to show the post, and can hide the Stories band and the People you may know carousel.
// @author       Jay Cackowski
// @homepageURL  https://github.com/jcackowski/tools
// @supportURL   https://github.com/jcackowski/tools/issues
// @license      MIT
// @icon         https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/icon.svg
// @match        https://www.facebook.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_addValueChangeListener
// @require      https://raw.githubusercontent.com/jcackowski/tools/settings-v1.0.0/userscripts/_shared/settings.js#sha256=6c05627aec6c4d1547713eec68cbd9ef093b7311a3c2a89abc5bc8a1a2e53ecd
// @run-at       document-start
// @downloadURL  https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/facebook-declutter/facebook-declutter.user.js
// @updateURL    https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/facebook-declutter/facebook-declutter.user.js
// ==/UserScript==

/*
 * How it works
 * - Facebook draws a post's "Ad" / "Sponsored" byline as an SVG <use> that
 *   points at another <use>, about a dozen times over, into a hidden SVG store
 *   at the end of <body>. The last link is a <text> holding the word. An
 *   organic post's byline resolves the same way to its timestamp
 *   ("5 minutes ago"), so the script follows each chain to its text and checks
 *   that text, not the sprite's shape or ids.
 * - Posts from Pages and people you don't follow have a "Follow" button next
 *   to the author's name, inside the post's <h4>. Ads, friends and Pages you
 *   follow don't.
 * - The Reels carousel is a feed post with a role="grid" holding several
 *   links to /reel/ pages. A friend's shared reel, and a video post opened
 *   in the comments dialog (whose comments link back to the reel), have
 *   /reel/ links but no grid.
 * - Feed posts are the elements with aria-posinset. Any change inside one
 *   queues it for a check, so labels that render after the post still count,
 *   and a post element Facebook reuses for different content is re-checked.
 *   SVG added outside the posts re-queues them all, because the store a
 *   label points into can arrive after the post.
 * - Posts are collapsed with an attribute and one stylesheet, without adding
 *   or removing nodes in Facebook's own tree. The bar is a ::before on the
 *   post; clicking it shows or collapses the post again.
 * - The Stories band above the feed is a role="region" whose role="grid"
 *   holds links to /stories/ pages. It isn't a feed post, so it is hidden
 *   outright by a CSS rule that an attribute on <html> switches on.
 * - The "People you may know" carousel is a feed post with links to
 *   /friends/suggestions/. It is hidden outright the same way, with no bar.
 * - Each category is a setting in the script manager's menu
 *   (_shared/settings.js). Turning one off or on re-checks the loaded posts.
 *   A bar setting per category hides that category's bars too, through an
 *   attribute on <html>.
 * - A post with an outbound l.facebook.com/l.php link, no ad label and no
 *   Follow button is logged to the console. Most ads have that link, so these
 *   log lines are the first sign that Facebook has changed how it draws the
 *   label.
 */

(() => {
    'use strict';

    // From _shared/settings.js (@require). Taken now, before another script
    // on the page can replace the global.
    const settingsLib = globalThis.jcSettings;

    const CONFIG = {
        // Byline words that mark an ad, compared case-insensitively.
        adLabels: ['Ad', 'Sponsored'],
        // Button text next to the author's name on posts from Pages and
        // people you don't follow.
        followLabels: ['Follow'],
        logUnlabelledOutboundPosts: true,
    };

    const settings = settingsLib.create({
        hideAds: { label: 'Hide ads', default: true },
        showAdBars: { label: 'Show bars for hidden ads', default: true },
        hideReels: { label: 'Hide Reels carousels', default: true },
        showReelsBars: { label: 'Show bars for hidden Reels carousels', default: true },
        hideUnfollowed: { label: "Hide posts from Pages you don't follow", default: true },
        showUnfollowedBars: { label: 'Show bars for hidden unfollowed posts', default: true },
        hideStories: { label: 'Hide Stories', default: true },
        hidePeopleYouMayKnow: { label: 'Hide People you may know', default: true },
    }, { onChange: (key) => (key in ROOT_SETTINGS || key.endsWith('Bars') ? applyRootAttrs() : recheckAll()) });

    const AD_LABELS = new Set(CONFIG.adLabels.map((l) => l.toLowerCase()));
    const FOLLOW_LABELS = new Set(CONFIG.followLabels.map((l) => l.toLowerCase()));
    const POST = '[aria-posinset]';
    const ATTR = 'data-fbdc';
    const MAX_CHAIN = 40;
    const MIN_CAROUSEL_REELS = 2;
    const LOG_DELAY_MS = 3000;
    const KINDS = {
        ad: { setting: 'hideAds', barSetting: 'showAdBars', name: 'Ad' },
        reels: { setting: 'hideReels', barSetting: 'showReelsBars', name: 'Reels' },
        unfollowed: { setting: 'hideUnfollowed', barSetting: 'showUnfollowedBars', name: 'Not followed' },
    };
    // Sections hidden outright with no bar: setting key to the selector that
    // a :root attribute hides. A feed post's children are hidden rather than
    // the post, as for collapsed posts.
    const ROOT_SETTINGS = {
        hideStories: '[role="region"]:has([role="grid"] a[href*="/stories/"])',
        hidePeopleYouMayKnow: `${POST}:has(a[href*="/friends/suggestions/"]) > *`,
    };

    const style = document.createElement('style');
    style.textContent = `
        [${ATTR}="collapsed"] > * { display: none !important; }
        [${ATTR}]::before {
            content: attr(${ATTR}-label);
            display: block;
            padding: 6px 12px;
            margin-bottom: 8px;
            border-radius: 8px;
            font: 13px/1.4 system-ui, sans-serif;
            color: var(--secondary-text, #65676b);
            background: var(--card-background, #f0f2f5);
            cursor: pointer;
        }
        [${ATTR}="shown"]::before { margin-bottom: 4px; }
        ${Object.keys(KINDS).map((kind) =>
            `:root[${ATTR}-nobars-${kind}] [${ATTR}="collapsed"][${ATTR}-kind="${kind}"]::before { display: none; }`).join('\n')}
        ${Object.entries(ROOT_SETTINGS).map(([key, selector]) =>
            `:root[${ATTR}-${key}] ${selector} { display: none !important; }`).join('\n')}
    `;
    document.documentElement.appendChild(style);

    // With a kind's bars off, its collapsed posts have no visible content and
    // take no space. Posts already shown keep their bar so they can be
    // collapsed again. Each ROOT_SETTINGS entry that is on hides its section.
    function applyRootAttrs() {
        const root = document.documentElement;
        for (const [kind, { barSetting }] of Object.entries(KINDS)) {
            root.toggleAttribute(`${ATTR}-nobars-${kind}`, !settings.get(barSetting));
        }
        for (const key of Object.keys(ROOT_SETTINGS)) {
            root.toggleAttribute(`${ATTR}-${key}`, settings.get(key));
        }
    }
    applyRootAttrs();

    const useHref = (el) => el.getAttribute('href') || el.getAttribute('xlink:href');

    // Follows a <use> through its chain of references and returns the text at
    // the end, or null if the chain breaks or loops.
    function resolveUseText(use) {
        const seen = new Set();
        let node = use;
        for (let i = 0; i < MAX_CHAIN; i++) {
            const ref = useHref(node);
            if (!ref || ref[0] !== '#') return null;
            const target = document.getElementById(ref.slice(1));
            if (!target || seen.has(target)) return null;
            seen.add(target);
            if (target.tagName === 'use') { node = target; continue; }
            const inner = target.querySelector(':scope > use');
            if (inner && !target.querySelector('text')) { node = inner; continue; }
            return target.textContent.trim();
        }
        return null;
    }

    function hasAdLabel(post) {
        for (const use of post.querySelectorAll('a use')) {
            const text = resolveUseText(use);
            if (text && AD_LABELS.has(text.toLowerCase())) return true;
        }
        return false;
    }

    function hasFollowButton(post) {
        for (const button of post.querySelectorAll('h4 [role="button"]')) {
            if (FOLLOW_LABELS.has(button.textContent.trim().toLowerCase())) return true;
        }
        return false;
    }

    const isReelsCarousel = (post) =>
        post.querySelectorAll('[role="grid"] a[href*="/reel/"]').length >= MIN_CAROUSEL_REELS;

    function kindOf(post) {
        if (hasAdLabel(post)) return 'ad';
        if (isReelsCarousel(post)) return 'reels';
        if (hasFollowButton(post)) return 'unfollowed';
        return null;
    }

    function barLabel(kind, name, collapsed) {
        const who = name ? ` — ${name}` : '';
        return `${KINDS[kind].name}${who} (click to ${collapsed ? 'show' : 'hide'})`;
    }

    function unmark(post) {
        post.removeAttribute(ATTR);
        post.removeAttribute(`${ATTR}-kind`);
        post.removeAttribute(`${ATTR}-label`);
    }

    const logged = new WeakSet();

    function check(post) {
        const kind = kindOf(post);
        const hide = kind && settings.get(KINDS[kind].setting);
        if (!hide) {
            if (post.hasAttribute(ATTR)) unmark(post);
        } else if (post.getAttribute(`${ATTR}-kind`) !== kind) {
            // New post, or a reused element that now holds a different kind.
            const name = post.querySelector('h4 a')?.textContent.trim();
            post.setAttribute(`${ATTR}-kind`, kind);
            post.setAttribute(`${ATTR}-label`, barLabel(kind, name, true));
            post.setAttribute(ATTR, 'collapsed');
        }
        if (!kind && CONFIG.logUnlabelledOutboundPosts && !logged.has(post) &&
            post.querySelector('a[href*="l.facebook.com/l.php"]')) {
            logged.add(post);
            // The label's SVG often lands a moment after the link does.
            setTimeout(() => {
                if (post.isConnected && !kindOf(post)) {
                    console.info('[Facebook Declutter] Post with an outbound link but no ad label:', post);
                }
            }, LOG_DELAY_MS);
        }
    }

    function recheckAll() {
        for (const post of document.querySelectorAll(POST)) queue(post);
    }

    // Clicks on the bar land on the post element itself, since the bar is its
    // ::before and, when collapsed, its children are hidden.
    document.addEventListener('click', (event) => {
        const post = event.target;
        if (!(post instanceof Element) || !post.hasAttribute(ATTR)) return;
        event.preventDefault();
        event.stopPropagation();
        const collapse = post.getAttribute(ATTR) === 'shown';
        const name = post.querySelector('h4 a')?.textContent.trim();
        post.setAttribute(ATTR, collapse ? 'collapsed' : 'shown');
        post.setAttribute(`${ATTR}-label`, barLabel(post.getAttribute(`${ATTR}-kind`), name, collapse));
    }, true);

    const pending = new Set();
    let scheduled = false;

    function flush() {
        scheduled = false;
        for (const post of pending) if (post.isConnected) check(post);
        pending.clear();
    }

    function queue(post) {
        pending.add(post);
        if (!scheduled) {
            scheduled = true;
            requestAnimationFrame(flush);
        }
    }

    new MutationObserver((records) => {
        let svgOutsidePosts = false;
        for (const record of records) {
            const post = record.target.closest?.(POST);
            if (post) queue(post);
            for (const node of record.addedNodes) {
                if (node.nodeType !== 1) continue;
                if (node.matches(POST)) queue(node);
                else for (const inner of node.querySelectorAll(POST)) queue(inner);
                if (!post && (node.tagName === 'svg' || node.tagName === 'use' || node.querySelector('svg'))) {
                    svgOutsidePosts = true;
                }
            }
        }
        // The SVG store a label points into can arrive after the post itself.
        if (svgOutsidePosts) recheckAll();
    }).observe(document.documentElement, { childList: true, subtree: true });
})();
