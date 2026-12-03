// ==UserScript==
// @name         Reddit Video Downloader
// @namespace    reddit-video-downloader
// @version      0.6.1
// @description  Right-click a Reddit-hosted (v.redd.it) video to download it, with sound, on old and new Reddit layouts.
// @author       Jay Cackowski
// @match        https://old.reddit.com/*
// @match        https://www.reddit.com/*
// @connect      sh.reddit.com
// @connect      packaged-media.redd.it
// @grant        GM_xmlhttpRequest
// @grant        GM_notification
// @require      https://raw.githubusercontent.com/jcackowski/tools/context-menu-v1.1.0/userscripts/_shared/context-menu.js#sha256=76ba5d6656c5348c366808442486c45cbadee66e1e9dae0229da51ad23387b4c
// @license      MIT
// @icon         https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/icon.svg
// @downloadURL  https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/reddit-video-downloader/reddit-video-downloader.user.js
// @updateURL    https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/reddit-video-downloader/reddit-video-downloader.user.js
// ==/UserScript==

/*
 * How it works
 * - Reddit stores v.redd.it videos as separate video and audio streams, but the
 *   new-Reddit post page also lists "packaged" MP4s (video + audio in one file)
 *   in the `packaged-media-json` attribute of its <shreddit-player>.
 * - The layout is detected from the page, not the hostname: www.reddit.com
 *   serves the old layout when the `redesign_optout` cookie is set.
 * - On the new layout that attribute is read straight from the page.
 * - On the old layout, which doesn't expose it, the post page is fetched from
 *   sh.reddit.com (which always serves the new layout) and parsed for the same
 *   attribute.
 * - The highest-bitrate MP4 is downloaded with GM_xmlhttpRequest (the file host
 *   sends no CORS headers) and saved through a temporary blob link.
 * - Packaged-media links are signed and expire after a few hours, so they are
 *   always read fresh when a download starts.
 * - Downloads start from a right-click menu (_shared/context-menu.js) on a
 *   video post's player, title or (old layout) thumbnail or expanded video,
 *   Reddit's or Reddit Enhancement Suite's. Desktop
 *   notifications report the start and the result.
 */

(() => {
    'use strict';

    // From _shared/context-menu.js (@require). Taken now, before another
    // script on the page can replace the global with a different version.
    const contextMenu = globalThis.jcContextMenu;

    // ---------------------------------------------------------------- network

    const request = (url, responseType) =>
        new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url,
                responseType,
                onload: (res) => {
                    if (res.status >= 200 && res.status < 300) {
                        resolve(responseType === 'blob' ? res.response : res.responseText);
                    } else {
                        reject(new Error(`HTTP ${res.status}`));
                    }
                },
                onerror: () => reject(new Error('network error')),
                ontimeout: () => reject(new Error('timed out')),
            });
        });

    // ---------------------------------------------------------- media lookup

    const pickBestMp4 = (packagedJson) => {
        let permutations = [];
        try {
            permutations = JSON.parse(packagedJson)?.playbackMp4s?.permutations || [];
        } catch {
            return null;
        }
        let best = null;
        for (const { source } of permutations) {
            if (source?.url && (!best || source.bitrateBps > best.bitrateBps)) best = source;
        }
        return best?.url || null;
    };

    // Prefers the player that belongs to the post; falls back to the first
    // player on the page (e.g. a crosspost showing the original's video).
    const findPackagedMp4 = (root, postId) => {
        const players = [...root.querySelectorAll('shreddit-player[packaged-media-json]')];
        const player = players.find((p) => p.getAttribute('post-id') === `t3_${postId}`) || players[0];
        return player ? pickBestMp4(player.getAttribute('packaged-media-json')) : null;
    };

    const fetchPackagedMp4 = async (postId) => {
        const html = await request(`https://sh.reddit.com/comments/${postId}/`, 'text');
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const url = findPackagedMp4(doc, postId);
        if (!url) throw new Error('no downloadable MP4 for this post');
        return url;
    };

    // ------------------------------------------------------------ file saving

    const slugify = (text) =>
        text
            .normalize('NFKD')
            .replace(/[̀-ͯ]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 60)
            .replace(/_+$/, '');

    const buildFilename = ({ subreddit, postId, title }) =>
        [subreddit, postId, slugify(title || '')].filter(Boolean).join('-') + '.mp4';

    const saveBlob = (blob, filename) => {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    };

    // ------------------------------------------------------- screen readers

    let liveRegion = null;
    const announce = (message) => {
        if (!liveRegion) {
            liveRegion = document.createElement('div');
            liveRegion.setAttribute('role', 'status');
            liveRegion.className = 'rvd-sr-only';
            document.body.append(liveRegion);
        }
        liveRegion.textContent = '';
        setTimeout(() => {
            liveRegion.textContent = message;
        }, 50);
    };

    // ---------------------------------------------------------- notifications

    // Desktop notifications say when a download starts, is saved or fails, so
    // you can switch tabs while it runs. The post ID is the tag, so each one
    // replaces the last for that post.
    const notify = (postId, title, text) => {
        if (typeof GM_notification !== 'function') return;
        GM_notification({ title, text, tag: postId, onclick: () => window.focus() });
    };

    // --------------------------------------------------------------- download

    const running = new Set();

    // `getUrl(forceFetch)` returns { url, fromPage }. A URL read from the current
    // page may have expired, so a failed download of one is retried once with a
    // freshly fetched URL.
    const runDownload = async ({ info, getUrl }) => {
        if (running.has(info.postId)) return;
        running.add(info.postId);
        const filename = buildFilename(info);
        const name = (info.title || filename).replace(/[.!?]+$/, '');
        announce(`Downloading ${filename}`);
        notify(info.postId, 'Downloading', `${name}…`);

        try {
            let { url, fromPage } = await getUrl(false);
            let blob;
            try {
                blob = await request(url, 'blob');
            } catch (error) {
                if (!fromPage) throw error;
                ({ url } = await getUrl(true));
                blob = await request(url, 'blob');
            }
            saveBlob(blob, filename);
            announce(`Saved ${filename}`);
            notify(info.postId, 'Saved', filename);
        } catch (error) {
            announce(`Download failed: ${error.message}. Right-click the video to try again.`);
            notify(info.postId, 'Download failed', `${name}: ${error.message}. Right-click the video to try again.`);
        } finally {
            running.delete(info.postId);
        }
    };

    // ------------------------------------------------------------ new reddit

    const NEW_POST = 'shreddit-post[post-type="video"][domain="v.redd.it"]';

    // On feed cards a link covering the whole card sits on top of the title,
    // so a right-click there counts as the title only inside the title's box.
    const isOnNewTitle = (post, event) => {
        if (event.target.closest('[slot="title"]')) return true;
        if (!event.target.closest('a[slot="full-post-link"]')) return false;
        const box = post.querySelector(':scope > [slot="title"]')?.getBoundingClientRect();
        return Boolean(box) && event.clientX >= box.left && event.clientX <= box.right &&
            event.clientY >= box.top && event.clientY <= box.bottom;
    };

    const newRedditVideo = (event) => {
        const post = event.target.closest(NEW_POST);
        if (!post) return null;
        const onPlayer = event.target.closest('shreddit-player, [slot="post-media-container"]');
        if (!onPlayer && !isOnNewTitle(post, event)) return null;
        const info = {
            postId: (post.id || '').replace(/^t3_/, ''),
            subreddit: post.getAttribute('subreddit-name') || '',
            title: post.getAttribute('post-title') || '',
        };
        if (!info.postId) return null;
        return {
            info,
            getUrl: async (forceFetch) => {
                const onPage = forceFetch ? null : findPackagedMp4(post, info.postId);
                if (onPage) return { url: onPage, fromPage: true };
                return { url: await fetchPackagedMp4(info.postId), fromPage: false };
            },
        };
    };

    // ------------------------------------------------------------ old reddit

    const OLD_POST = '.thing.link[data-domain="v.redd.it"]:not([data-promoted="true"])';

    const oldRedditVideo = (event) => {
        const thing = event.target.closest(OLD_POST);
        if (!thing || !event.target.closest('a.thumbnail, a.title, .expando, .res-expando-box')) return null;
        const info = {
            postId: (thing.dataset.fullname || '').replace(/^t3_/, ''),
            subreddit: thing.dataset.subreddit || '',
            title: thing.querySelector('a.title')?.textContent.trim() || '',
        };
        if (!info.postId) return null;
        return { info, getUrl: async () => ({ url: await fetchPackagedMp4(info.postId), fromPage: false }) };
    };

    // -------------------------------------------------------------- the menu

    // Reads the first mostly-opaque background behind the right-clicked spot,
    // so any theme (new Reddit dark mode, RES night mode, subreddit styles) is
    // handled the same way.
    const isOnDarkBackground = (element) => {
        for (let node = element; node; node = node.parentElement) {
            const match = getComputedStyle(node).backgroundColor.match(/[\d.]+/g);
            if (!match) continue;
            const [r, g, b, alpha = 1] = match.map(Number);
            if (alpha < 0.5) continue;
            return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
        }
        return false;
    };

    // Each finder only matches its own layout's markup, so both run on any page.
    let clicked = document.documentElement;
    contextMenu?.attach({
        label: 'Video',
        resolve: (event) => {
            const video = newRedditVideo(event) || oldRedditVideo(event);
            if (video) clicked = event.target;
            return video;
        },
        items: [{ label: 'Download video', onSelect: runDownload }],
        theme: () => (isOnDarkBackground(clicked) ? 'dark' : 'light'),
    });

    // ----------------------------------------------------------------- styles

    const style = document.createElement('style');
    style.textContent = `
        .rvd-sr-only {
            position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px;
            overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
        }
    `;
    document.head.append(style);
})();
