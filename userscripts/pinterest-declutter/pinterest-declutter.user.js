// ==UserScript==
// @name         Pinterest Declutter
// @namespace    github.com/jcackowski/tools
// @version      0.1.2
// @description  Removes promoted pins and shopping pins from Pinterest feeds and search, and hides the sign-up prompts shown when logged out.
// @author       Jay Cackowski
// @homepageURL  https://github.com/jcackowski/tools
// @supportURL   https://github.com/jcackowski/tools/issues
// @license      MIT
// @icon         https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/icon.svg
// @match        https://www.pinterest.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_addValueChangeListener
// @grant        unsafeWindow
// @require      https://raw.githubusercontent.com/jcackowski/tools/settings-v1.0.0/userscripts/_shared/settings.js#sha256=6c05627aec6c4d1547713eec68cbd9ef093b7311a3c2a89abc5bc8a1a2e53ecd
// @inject-into  page
// @run-at       document-start
// @downloadURL  https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/pinterest-declutter/pinterest-declutter.user.js
// @updateURL    https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/pinterest-declutter/pinterest-declutter.user.js
// ==/UserScript==

/*
 * How it works
 * - Pinterest's grid places every pin at a fixed position worked out from
 *   its measured height, and doesn't measure again. A pin hidden with CSS
 *   leaves a hole. So pins are removed from Pinterest's data before the grid
 *   sees them instead.
 * - Pin data reaches the page as JSON: the first page in the
 *   __PWS_INITIAL_PROPS__ script tag, later pages from
 *   /resource/...Resource/get/ requests. Pinterest parses both with
 *   JSON.parse, so the script wraps the page's JSON.parse at document-start
 *   and drops matching pins from every array in the result, and from the
 *   first page's map of pins keyed by id.
 * - Pinterest hides ad data from this point: it sends a pin's ad fields
 *   (is_promoted, advertiser, ad data and so on) under random 8-character
 *   names, or encrypted into one string, and only restores them after
 *   JSON.parse returns. So ads are recognised by shape, without depending on
 *   the names (see isAd): any of those fields true or holding an object, an
 *   encrypted string far longer than an organic pin's, or ad ids that differ
 *   from the numeric ids organic pins have.
 * - Shopping pins, the ones drawn with a price-tag icon, have
 *   is_eligible_for_pdp: true. Shop modules such as "Shop christmas gifts"
 *   are stories whose story_type contains "shop".
 * - The pin open in the current /pin/<id>/ page is never dropped.
 * - The ads' "Sponsored" byline is an SVG <use> pointing into a hidden SVG
 *   store whose <text> holds the word, plus a zero-width space. A pin in the
 *   grid whose byline resolves to that word is logged to the console, since
 *   one getting through means Pinterest has changed how it marks ads.
 * - Sign-up prompts shown when logged out (the full-page sign-up modal and
 *   the bottom-right "You are signed out" box) are hidden with one
 *   stylesheet, which also lifts the scroll lock the modal puts on <body>.
 * - Each part is a setting in the script manager's menu (_shared/settings.js).
 *   The pin settings apply to pins loaded after the change; reload to apply
 *   them to the whole page.
 */

(() => {
    'use strict';

    // From _shared/settings.js (@require). Taken now, before another script
    // on the page can replace the global.
    const settingsLib = globalThis.jcSettings;

    const CONFIG = {
        // Byline words that mark an ad, compared case-insensitively after
        // removing zero-width characters.
        adLabels: ['Sponsored', 'Promoted'],
        logAdsThatGetThrough: true,
    };

    const settings = settingsLib.create({
        hideAds: { label: 'Hide promoted pins', default: true },
        hideShopping: { label: 'Hide shopping pins', default: true },
        hideSignupPrompts: { label: 'Hide sign-up prompts when logged out', default: true },
    }, { onChange: (key) => key === 'hideSignupPrompts' && applySignupPrompts() });

    const page = typeof unsafeWindow === 'undefined' ? window : unsafeWindow;
    const ATTR = 'data-pindc';
    const AD_LABELS = new Set(CONFIG.adLabels.map((l) => l.toLowerCase()));
    const ZERO_WIDTH = /[\u200b-\u200f\u2060\ufeff]/g;
    const MAX_CHAIN = 40;

    // ---- Pin data ----

    function currentPinId() {
        return location.pathname.match(/^\/pin\/(\d+)/)?.[1];
    }

    // Pinterest sends a pin's ad fields under random 8-character names (e.g.
    // "qs5gcyzw" for is_promoted) and renames them after parsing. On organic
    // pins those fields are all false or "0"; on ads at least one is true or
    // holds an object (the advertiser, ad data and so on). Only names with a
    // digit are checked for those values, since real 8-letter keys such as
    // "metadata" can hold objects.
    const OBFUSCATED_KEY = /^(?=[a-z\d]*\d)[a-z\d]{8}$/;

    // Pinterest can instead encrypt those fields into one string per pin
    // (under another random name, which may be all letters, e.g. "wymbuwez"),
    // which it decodes after parsing. An organic pin's string holds a few
    // false flags and is about 300 characters; an ad's holds the advertiser
    // and ad data and is over 3,000.
    const PACK_KEY = /^[a-z\d]{8}$/;
    const AD_PACK_MIN_LENGTH = 1000;

    // Ads also have long mixed-case ids where organic pins have numeric ones,
    // though in an encrypted ad the real id is inside the string. In the first
    // page's map of pins an ad's cacheable_id (the id the grid uses) differs
    // from its id; organic pins have no cacheable_id there.
    // Some first pages leave both out of an ad entirely. Most ads have a
    // call-to-action button ("Learn more", "Shop now"), which organic pins
    // almost never have.
    function isAd(pin) {
        if (pin.is_promoted === true) return true;
        if (pin.call_to_action_text) return true;
        if (typeof pin.id === 'string' && !/^\d+$/.test(pin.id)) return true;
        if (pin.cacheable_id !== undefined && String(pin.cacheable_id) !== String(pin.id)) return true;
        for (const key of Object.keys(pin)) {
            const value = pin[key];
            if (typeof value === 'string' && value.length >= AD_PACK_MIN_LENGTH && PACK_KEY.test(key)) return true;
            if (!OBFUSCATED_KEY.test(key)) continue;
            if (value === true || (value && typeof value === 'object')) return true;
        }
        return false;
    }

    function shouldDrop(item, keepId) {
        if (!item || typeof item !== 'object') return false;
        // Modules such as "Shop christmas gifts", whose products are shopping
        // pins.
        if (item.type === 'story') {
            return settings.get('hideShopping') && /shop/i.test(String(item.story_type));
        }
        if (item.type !== 'pin') return false;
        if (keepId && String(item.id) === keepId) return false;
        return (settings.get('hideAds') && isAd(item)) ||
            (settings.get('hideShopping') && item.is_eligible_for_pdp === true);
    }

    // Keys of the first page's map of pins: numeric pin ids, or the long
    // mixed-case ids ads get.
    const PIN_ID_KEY = /^(\d+|(?=[\w-]*[A-Z])[\w-]{20,})$/;

    // An entry in that map. Organic pins are stored under their own id; ads
    // under their grid id, which differs from the id inside.
    function shouldDropEntry(key, item, keepId) {
        if (!item || typeof item !== 'object' || item.type !== 'pin' || !PIN_ID_KEY.test(key)) return false;
        if (key === keepId) return false;
        return shouldDrop(item, keepId) || (settings.get('hideAds') && key !== String(item.id));
    }

    // Removes matching pins, in place, from every array in a parsed value and
    // from the first page's map of pins.
    function prune(value, keepId) {
        if (!value || typeof value !== 'object') return;
        if (Array.isArray(value)) {
            for (let i = value.length - 1; i >= 0; i--) {
                if (shouldDrop(value[i], keepId)) value.splice(i, 1);
                else prune(value[i], keepId);
            }
            return;
        }
        for (const key in value) {
            const item = value[key];
            if (shouldDropEntry(key, item, keepId)) delete value[key];
            else prune(item, keepId);
        }
    }

    // Pinterest later wraps JSON.parse with its own function, which restores
    // the ad fields after calling this one.
    const nativeParse = page.JSON.parse;
    page.JSON.parse = function parse(text, reviver) {
        const value = nativeParse.call(this, text, reviver);
        if (typeof text === 'string' && text.includes('"pin"') &&
            (settings.get('hideAds') || settings.get('hideShopping'))) {
            try {
                prune(value, currentPinId());
            } catch (error) {
                console.warn('[Pinterest Declutter] Could not filter pins:', error);
            }
        }
        return value;
    };

    // At document-start the <html> element may not exist yet.
    function whenRoot(fn) {
        if (document.documentElement) return fn();
        new MutationObserver((records, observer) => {
            if (!document.documentElement) return;
            observer.disconnect();
            fn();
        }).observe(document, { childList: true });
    }

    // ---- Sign-up prompts ----

    const style = document.createElement('style');
    style.textContent = `
        :root[${ATTR}-signup] [data-test-id="fullPageSignupModal"],
        :root[${ATTR}-signup] [data-test-id="giftWrap"]:has([data-test-id="bottom-right-upsell"]) {
            display: none !important;
        }
        :root[${ATTR}-signup] body:has([data-test-id="fullPageSignupModal"]) {
            overflow-y: scroll !important;
        }
    `;

    function applySignupPrompts() {
        document.documentElement?.toggleAttribute(`${ATTR}-signup`, settings.get('hideSignupPrompts'));
    }

    whenRoot(() => {
        document.documentElement.appendChild(style);
        applySignupPrompts();
    });

    // ---- Ads that get through ----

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
            return target.textContent;
        }
        return null;
    }

    function hasAdLabel(item) {
        for (const use of item.querySelectorAll('use')) {
            const text = resolveUseText(use)?.replace(ZERO_WIDTH, '').trim().toLowerCase();
            if (text && AD_LABELS.has(text)) return true;
        }
        return false;
    }

    if (CONFIG.logAdsThatGetThrough) {
        const logged = new WeakSet();
        let scheduled = false;

        const scan = () => {
            scheduled = false;
            if (!settings.get('hideAds')) return;
            for (const item of document.querySelectorAll('[data-grid-item]')) {
                if (!logged.has(item) && hasAdLabel(item)) {
                    logged.add(item);
                    console.info('[Pinterest Declutter] Promoted pin got through:', item);
                }
            }
        };

        whenRoot(() => new MutationObserver(() => {
            if (!scheduled) {
                scheduled = true;
                setTimeout(scan, 1000);
            }
        }).observe(document.documentElement, { childList: true, subtree: true }));
    }
})();
