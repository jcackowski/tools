// ==UserScript==
// @name         Facebook Ad Hider
// @namespace    github.com/jcackowski/tools
// @version      0.1.0
// @description  Collapses sponsored posts in the Facebook feed to a thin bar you can click to show the post.
// @author       Jay Cackowski
// @homepageURL  https://github.com/jcackowski/tools
// @supportURL   https://github.com/jcackowski/tools/issues
// @license      MIT
// @icon         https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/icon.svg
// @match        https://www.facebook.com/*
// @grant        none
// @run-at       document-start
// @downloadURL  https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/facebook-ad-hider/facebook-ad-hider.user.js
// @updateURL    https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/facebook-ad-hider/facebook-ad-hider.user.js
// ==/UserScript==

/*
 * How it works
 * - Facebook draws a post's "Ad" / "Sponsored" byline as an SVG <use> that
 *   points at another <use>, about a dozen times over, into a hidden SVG store
 *   at the end of <body>. The last link is a <text> holding the word. An
 *   organic post's byline resolves the same way to its timestamp
 *   ("5 minutes ago"), so the script follows each chain to its text and checks
 *   that text, not the sprite's shape or ids.
 * - Feed posts are the elements with aria-posinset. Any change inside one
 *   queues it for a check, so labels that render after the post still count,
 *   and a post element Facebook reuses for different content is re-checked.
 *   SVG added outside the posts re-queues them all, because the store a
 *   label points into can arrive after the post.
 * - Ads are collapsed with an attribute and one stylesheet, without adding or
 *   removing nodes in Facebook's own tree. The bar is a ::before on the post;
 *   clicking it shows or collapses the post again.
 * - A post with an outbound l.facebook.com/l.php link but no ad label is
 *   logged to the console. Every ad seen so far has that link, so these log
 *   lines are the first sign that Facebook has changed how it draws the label.
 */

(() => {
    'use strict';

    const CONFIG = {
        // Byline words that mark an ad, compared case-insensitively.
        labels: ['Ad', 'Sponsored'],
        logUnlabelledOutboundPosts: true,
    };

    const LABELS = new Set(CONFIG.labels.map((l) => l.toLowerCase()));
    const POST = '[aria-posinset]';
    const ATTR = 'data-fbah';
    const MAX_CHAIN = 40;
    const LOG_DELAY_MS = 3000;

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
    `;
    document.documentElement.appendChild(style);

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
            if (text && LABELS.has(text.toLowerCase())) return true;
        }
        return false;
    }

    const logged = new WeakSet();

    function check(post) {
        const isAd = hasAdLabel(post);
        const state = post.getAttribute(ATTR);
        if (isAd && !state) {
            const name = post.querySelector('h4 a')?.textContent.trim();
            post.setAttribute(`${ATTR}-label`, `Ad hidden${name ? ` — ${name}` : ''} (click to show)`);
            post.setAttribute(ATTR, 'collapsed');
        } else if (!isAd && state) {
            post.removeAttribute(ATTR);
            post.removeAttribute(`${ATTR}-label`);
        }
        if (!isAd && CONFIG.logUnlabelledOutboundPosts && !logged.has(post) &&
            post.querySelector('a[href*="l.facebook.com/l.php"]')) {
            logged.add(post);
            // The label's SVG often lands a moment after the link does.
            setTimeout(() => {
                if (post.isConnected && !hasAdLabel(post)) {
                    console.info('[Facebook Ad Hider] Post with an outbound link but no ad label:', post);
                }
            }, LOG_DELAY_MS);
        }
    }

    // Clicks on the bar land on the post element itself, since the bar is its
    // ::before and, when collapsed, its children are hidden.
    document.addEventListener('click', (event) => {
        const post = event.target;
        if (!(post instanceof Element) || !post.hasAttribute(ATTR)) return;
        event.preventDefault();
        event.stopPropagation();
        const collapse = post.getAttribute(ATTR) === 'shown';
        post.setAttribute(ATTR, collapse ? 'collapsed' : 'shown');
        post.setAttribute(`${ATTR}-label`, post.getAttribute(`${ATTR}-label`)
            .replace(/^Ad (hidden|shown)/, collapse ? 'Ad hidden' : 'Ad shown')
            .replace(/\(click to (show|hide)\)$/, collapse ? '(click to show)' : '(click to hide)'));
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
        // The SVG store a label resolves into can arrive after the post itself.
        if (svgOutsidePosts) for (const post of document.querySelectorAll(POST)) queue(post);
    }).observe(document.documentElement, { childList: true, subtree: true });
})();
