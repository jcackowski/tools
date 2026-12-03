// ==UserScript==
// @name         YouTube yt-dlp Download
// @namespace    github.com/jcackowski/tools
// @version      0.8.0
// @description  Right-click a YouTube video to hand it to yt-dlp on your computer.
// @author       Jay Cackowski
// @homepageURL  https://github.com/jcackowski/tools
// @supportURL   https://github.com/jcackowski/tools/issues
// @license      MIT
// @icon         https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/icon.svg
// @match        https://www.youtube.com/*
// @grant        none
// @require      https://raw.githubusercontent.com/jcackowski/tools/notifications-v1.0.0/userscripts/_shared/notifications.js#sha256=b36f0c3f5c345de737fa7d1f6a6151c889c8bb81e43fac3302a194d0eff59029
// @require      https://raw.githubusercontent.com/jcackowski/tools/context-menu-v1.1.0/userscripts/_shared/context-menu.js#sha256=76ba5d6656c5348c366808442486c45cbadee66e1e9dae0229da51ad23387b4c
// @downloadURL  https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/youtube-yt-dlp-download/youtube-yt-dlp-download.user.js
// @updateURL    https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/youtube-yt-dlp-download/youtube-yt-dlp-download.user.js
// ==/UserScript==

/*
 * How it works
 * - Right-clicking a video opens a small menu (_shared/context-menu.js)
 *   instead of YouTube's or the browser's. Its "Download with yt-dlp" opens a
 *   `ytdlp:youtube/<video ID>` link. Windows passes it to ytdlp-handler.ps1
 *   (set up by _shared/yt-dlp-handler/install.ps1), which runs yt-dlp in the
 *   background and reports through Windows notifications.
 * - Only the video ID is sent; the handler rebuilds the YouTube URL itself.
 * - On a player (watch page, Shorts) the video comes from the
 *   player itself. Right-clicking again opens YouTube's own player menu, and
 *   once more the browser's, as YouTube already does.
 * - On a thumbnail or title, the video comes from the link it sits in.
 *   Right-clicking again opens the browser's menu.
 */

(() => {
    'use strict';

    // From _shared/notifications.js and _shared/context-menu.js (@require).
    // Taken now, before another script on the page can replace the globals
    // with different versions.
    const notifications = globalThis.jcNotifications;
    const contextMenu = globalThis.jcContextMenu;

    const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
    const VIDEO_LINK = /^\/(?:watch\?(?:.*&)?v=|shorts\/)([A-Za-z0-9_-]{11})(?:[&/?#]|$)/;
    const PLAYER = '.html5-video-player';

    // YouTube's player menu is open. While it is, a right-click on the player
    // is left to YouTube, which closes its menu and lets the browser's open.
    const youTubeMenuOpen = () => [...document.querySelectorAll('.ytp-contextmenu')]
        .some((menu) => getComputedStyle(menu).display !== 'none');

    // getVideoData() is the player's own API; it knows what is playing even
    // after YouTube switches videos without reloading the page. Links and
    // .ytp-no-contextmenu areas in the player are skipped, as YouTube's own
    // menu skips them; video links there are handled like thumbnails below.
    const playerVideo = (event) => {
        const player = event.target.closest(PLAYER);
        if (!player || youTubeMenuOpen() || event.target.closest('a, .ytp-no-contextmenu')) return null;
        const data = player.getVideoData?.();
        return data && VIDEO_ID.test(data.video_id || '') ? { id: data.video_id, title: data.title || '' } : null;
    };

    // Thumbnails and titles are links to the video. The title is the nearest
    // one around the link that names a single video.
    const linkedVideo = (event) => {
        const link = event.target.closest('a[href]');
        const match = link?.getAttribute('href').match(VIDEO_LINK);
        if (!match) return null;
        const id = match[1];
        for (let node = link; node && node !== document.body; node = node.parentElement) {
            const ids = new Set([...node.querySelectorAll('a[href]')]
                .map((a) => a.getAttribute('href').match(VIDEO_LINK)?.[1]).filter(Boolean));
            if (ids.size > 1) break;
            const title = node.querySelector('#video-title, h3, a[title]');
            const text = (title?.getAttribute('title') || title?.textContent || '').trim();
            if (text) return { id, title: text };
        }
        return { id, title: '' };
    };

    // ------------------------------------------------------- screen readers

    let liveRegion = null;
    const announce = (message) => {
        if (!liveRegion) {
            liveRegion = document.createElement('div');
            liveRegion.setAttribute('role', 'status');
            liveRegion.className = 'yyd-sr-only';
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
    const SETUP_URL = 'https://github.com/jcackowski/tools/tree/main/userscripts/youtube-yt-dlp-download#install';

    // YouTube's dark theme sets the `dark` attribute on <html>.
    const theme = () => (document.documentElement.hasAttribute('dark') ? 'dark' : 'light');

    const sendToYtDlp = (video) => {
        location.href = `ytdlp:youtube/${video.id}`;
        const name = video.title ? `“${video.title}”` : 'This video';
        const message = `${name} should show up in a Windows notification within a few seconds. If it doesn't, the yt-dlp helper isn't installed on this PC yet.`;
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
            theme: theme(),
        });
    };

    // -------------------------------------------------------------- the menu

    const items = [{ label: 'Download with yt-dlp', onSelect: sendToYtDlp }];
    contextMenu?.attach({
        label: 'Video',
        resolve: playerVideo,
        items,
        theme,
        hint: "Right-click again for YouTube's menu.",
    });
    contextMenu?.attach({ label: 'Video', resolve: linkedVideo, items, theme });

    // ----------------------------------------------------------------- styles

    const style = document.createElement('style');
    style.textContent = `
        .yyd-sr-only {
            position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px;
            overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
        }
    `;
    document.head.append(style);
})();
