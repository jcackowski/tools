// ==UserScript==
// @name         Facebook yt-dlp Download
// @namespace    github.com/jcackowski/tools
// @version      0.2.1
// @description  Right-click a Facebook video to hand it to yt-dlp on your computer.
// @author       Jay Cackowski
// @homepageURL  https://github.com/jcackowski/tools
// @supportURL   https://github.com/jcackowski/tools/issues
// @license      MIT
// @icon         https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/icon.svg
// @match        https://www.facebook.com/*
// @grant        none
// @require      https://raw.githubusercontent.com/jcackowski/tools/notifications-v1.0.0/userscripts/_shared/notifications.js#sha256=b36f0c3f5c345de737fa7d1f6a6151c889c8bb81e43fac3302a194d0eff59029
// @require      https://raw.githubusercontent.com/jcackowski/tools/context-menu-v1.1.0/userscripts/_shared/context-menu.js#sha256=76ba5d6656c5348c366808442486c45cbadee66e1e9dae0229da51ad23387b4c
// @downloadURL  https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/facebook-yt-dlp-download/facebook-yt-dlp-download.user.js
// @updateURL    https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/facebook-yt-dlp-download/facebook-yt-dlp-download.user.js
// ==/UserScript==

/*
 * How it works
 * - Right-clicking a video opens a small menu (_shared/context-menu.js)
 *   instead of the browser's. Its "Download with yt-dlp" opens a
 *   `ytdlp:facebook/<video ID>` link. Windows passes it to ytdlp-handler.ps1
 *   (set up by _shared/yt-dlp-handler/install.ps1), which runs yt-dlp in the
 *   background and reports through Windows notifications.
 * - Only the video ID is sent; the handler rebuilds the Facebook URL itself.
 * - Feed posts and Reels wrap each video in an element with a data-video-id
 *   attribute. The video page (/watch/?v=) has none, so a video there is
 *   taken from the page's address.
 * - When no video is found, the browser's menu opens as usual. Right-clicking
 *   again while the menu is open also opens the browser's menu.
 */

(() => {
    'use strict';

    // From _shared/notifications.js and _shared/context-menu.js (@require).
    // Taken now, before another script on the page can replace the globals
    // with different versions.
    const notifications = globalThis.jcNotifications;
    const contextMenu = globalThis.jcContextMenu;

    const VIDEO_ID = /^[0-9]{1,20}$/;

    const pageVideoId = () => {
        const reel = location.pathname.match(/^\/reel\/([0-9]{1,20})\/?$/);
        if (reel) return reel[1];
        const id = location.pathname.startsWith('/watch') ? new URL(location.href).searchParams.get('v') : null;
        return id && VIDEO_ID.test(id) ? id : null;
    };

    const isOverVideo = (x, y) => [...document.querySelectorAll('video')].some((video) => {
        const box = video.getBoundingClientRect();
        return box.width > 0 && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    });

    const videoIdAt = (event) => {
        const id = event.target.closest('[data-video-id]')?.dataset.videoId;
        if (id && VIDEO_ID.test(id)) return id;
        return isOverVideo(event.clientX, event.clientY) ? pageVideoId() : null;
    };

    // ------------------------------------------------------- screen readers

    let liveRegion = null;
    const announce = (message) => {
        if (!liveRegion) {
            liveRegion = document.createElement('div');
            liveRegion.setAttribute('role', 'status');
            liveRegion.className = 'fyd-sr-only';
            document.body.append(liveRegion);
        }
        liveRegion.textContent = '';
        setTimeout(() => {
            liveRegion.textContent = message;
        }, 50);
    };

    // ---------------------------------------------------------------- sending

    // The page can't tell whether the ytdlp: link reached the helper, so every
    // download opens a modal saying what to expect.
    const SETUP_URL = 'https://github.com/jcackowski/tools/tree/main/userscripts/facebook-yt-dlp-download#install';

    // Facebook's dark mode shows as a dark page background, not a class on <html>.
    const pageIsDark = () => {
        const [r, g, b] = (getComputedStyle(document.body).backgroundColor.match(/[0-9.]+/g) || []).map(Number);
        return r + g + b < 384;
    };

    const sendToYtDlp = (id) => {
        location.href = `ytdlp:facebook/${id}`;
        const message = "This video should show up in a Windows notification within a few seconds. If it doesn't, the yt-dlp helper isn't installed on this PC yet.";
        // If the @require'd library didn't load, screen readers still hear it.
        if (!notifications) {
            announce(message);
            return;
        }
        notifications.showModal({
            title: 'Sent to yt-dlp',
            message,
            link: { text: 'Install the helper', href: SETUP_URL },
            closeLabel: 'Got it',
            theme: pageIsDark() ? 'dark' : 'light',
        });
    };

    contextMenu?.attach({
        label: 'Video',
        resolve: videoIdAt,
        items: [{ label: 'Download with yt-dlp', onSelect: sendToYtDlp }],
        theme: () => (pageIsDark() ? 'dark' : 'light'),
    });

    // ----------------------------------------------------------------- styles

    const style = document.createElement('style');
    style.textContent = `
        .fyd-sr-only {
            position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px;
            overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
        }
    `;
    document.head.append(style);
})();
