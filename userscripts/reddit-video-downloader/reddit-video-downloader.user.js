// ==UserScript==
// @name         Reddit Video Downloader
// @namespace    reddit-video-downloader
// @version      0.7.0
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
 * - Videos over about 2 minutes have no packaged MP4. For those, the best
 *   video and audio streams listed in v.redd.it's DASH manifest are downloaded
 *   and merged into one MP4 in the browser (see "merging" below).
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

    const STREAMS_BASE = /^https:\/\/v\.redd\.it\/[A-Za-z0-9]+/;

    // Returns { mp4, streams }: the packaged MP4's URL, if Reddit made one, and
    // the video's v.redd.it address, where its separate streams are listed.
    // Prefers the player that belongs to the post; falls back to the first
    // player on the page (e.g. a crosspost showing the original's video).
    const findMedia = (root, postId) => {
        const players = [...root.querySelectorAll('shreddit-player')];
        const player = players.find((p) => p.getAttribute('post-id') === `t3_${postId}`) || players[0];
        if (!player) return null;
        const mp4 = pickBestMp4(player.getAttribute('packaged-media-json') || '');
        const streams = (player.getAttribute('src') || '').match(STREAMS_BASE)?.[0] || null;
        return mp4 || streams ? { mp4, streams } : null;
    };

    const fetchMedia = async (postId) => {
        const html = await request(`https://sh.reddit.com/comments/${postId}/`, 'text');
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const media = findMedia(doc, postId);
        if (!media) throw new Error('no video found on the post page');
        return media;
    };

    // ---------------------------------------------------------------- merging

    // Reddit only packages videos up to about 2 minutes. Longer ones exist only
    // as separate video and audio streams: CMAF files, which are fragmented
    // MP4s with one track each, whose fragments (moof + mdat) address their
    // media data relative to the moof. They are merged into one two-track
    // fragmented MP4 by joining the two track headers and interleaving the
    // fragments by start time. The media data itself is copied unchanged.

    const VIDEO_TRACK = 1;
    const AUDIO_TRACK = 2;

    const setUint32 = (bytes, offset, value) =>
        new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(offset, value);

    // Lists the boxes between start and end as { type, start, body, end }.
    const readBoxes = (bytes, start = 0, end = bytes.length) => {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const boxes = [];
        for (let p = start; p < end;) {
            if (p + 8 > end) throw new Error('damaged MP4 data');
            let size = view.getUint32(p);
            let header = 8;
            if (size === 1) {
                size = Number(view.getBigUint64(p + 8));
                header = 16;
            } else if (size === 0) {
                size = end - p;
            }
            if (size < header || p + size > end) throw new Error('damaged MP4 data');
            const type = String.fromCharCode(...bytes.subarray(p + 4, p + 8));
            boxes.push({ type, start: p, body: p + header, end: p + size });
            p += size;
        }
        return boxes;
    };

    const findBox = (bytes, parent, ...path) => path.reduce((box, type) => {
        const found = readBoxes(bytes, box.body, box.end).find((child) => child.type === type);
        if (!found) throw new Error(`MP4 data has no ${type} box`);
        return found;
    }, parent);

    const makeBox = (type, parts) => {
        const box = new Uint8Array(8 + parts.reduce((total, part) => total + part.byteLength, 0));
        setUint32(box, 0, box.byteLength);
        for (let i = 0; i < 4; i++) box[4 + i] = type.charCodeAt(i);
        let offset = 8;
        for (const part of parts) {
            box.set(part, offset);
            offset += part.byteLength;
        }
        return box;
    };

    // Version 1 full boxes use 64-bit times, so fields after them move by 8.
    const isVersion1 = (bytes, box) => bytes[box.body] === 1;

    const parseTrack = (buffer) => {
        const bytes = new Uint8Array(buffer);
        const view = new DataView(buffer);
        const top = readBoxes(bytes);
        const root = { body: 0, end: bytes.length };
        const ftyp = findBox(bytes, root, 'ftyp');
        const moov = findBox(bytes, root, 'moov');
        const moovChildren = readBoxes(bytes, moov.body, moov.end);
        const traks = moovChildren.filter((box) => box.type === 'trak');
        if (traks.length !== 1) throw new Error('expected one track per stream');
        const mdhd = findBox(bytes, traks[0], 'mdia', 'mdhd');
        const timescale = view.getUint32(mdhd.body + (isVersion1(bytes, mdhd) ? 20 : 12));

        const fragments = [];
        top.forEach((moof, index) => {
            if (moof.type !== 'moof') return;
            const mdat = top[index + 1];
            if (mdat?.type !== 'mdat') throw new Error('fragment without media data');
            const trafs = readBoxes(bytes, moof.body, moof.end).filter((box) => box.type === 'traf');
            if (trafs.length !== 1) throw new Error('expected one track per fragment');
            const tfhd = findBox(bytes, trafs[0], 'tfhd');
            // An absolute base offset would break once the fragment moves.
            if (view.getUint32(tfhd.body) & 0x1) throw new Error('unsupported fragment layout');
            const tfdt = findBox(bytes, trafs[0], 'tfdt');
            const time = isVersion1(bytes, tfdt) ? Number(view.getBigUint64(tfdt.body + 4)) : view.getUint32(tfdt.body + 4);
            fragments.push({
                moof,
                mdat,
                trackIdAt: tfhd.body + 4 - moof.start,
                sequenceAt: findBox(bytes, moof, 'mfhd').body + 4 - moof.start,
                seconds: time / timescale,
            });
        });
        if (!fragments.length) throw new Error('not a fragmented MP4 file');
        return { bytes, ftyp, moovChildren, trak: traks[0], mvex: findBox(bytes, moov, 'mvex'), fragments };
    };

    // Copies of the track's header and fragments, renumbered to `id`.
    const prepareTrack = (track, id) => {
        const { bytes } = track;
        const copy = (box) => bytes.slice(box.start, box.end);

        const trak = copy(track.trak);
        const tkhd = findBox(bytes, track.trak, 'tkhd');
        setUint32(trak, tkhd.body + (isVersion1(bytes, tkhd) ? 20 : 12) - track.trak.start, id);

        const trexBox = findBox(bytes, track.mvex, 'trex');
        const trex = copy(trexBox);
        setUint32(trex, trexBox.body + 4 - trexBox.start, id);

        const fragments = track.fragments.map((fragment) => {
            const moof = copy(fragment.moof);
            setUint32(moof, fragment.trackIdAt, id);
            const mdat = bytes.subarray(fragment.mdat.start, fragment.mdat.end);
            return { moof, mdat, sequenceAt: fragment.sequenceAt, seconds: fragment.seconds };
        });
        return { trak, trex, fragments };
    };

    const mergeTracks = (videoBuffer, audioBuffer) => {
        const video = parseTrack(videoBuffer);
        const audio = parseTrack(audioBuffer);
        const videoParts = prepareTrack(video, VIDEO_TRACK);
        const audioParts = prepareTrack(audio, AUDIO_TRACK);

        // The video's movie header and fragment duration, with next_track_ID
        // (the header's last field) moved past both tracks.
        const mvhdBox = video.moovChildren.find((box) => box.type === 'mvhd');
        if (!mvhdBox) throw new Error('MP4 data has no mvhd box');
        const mvhd = video.bytes.slice(mvhdBox.start, mvhdBox.end);
        setUint32(mvhd, mvhd.byteLength - 4, AUDIO_TRACK + 1);
        const mehd = readBoxes(video.bytes, video.mvex.body, video.mvex.end).find((box) => box.type === 'mehd');
        const mvex = makeBox('mvex', [
            ...(mehd ? [video.bytes.slice(mehd.start, mehd.end)] : []),
            videoParts.trex,
            audioParts.trex,
        ]);
        const moov = makeBox('moov', [mvhd, videoParts.trak, audioParts.trak, mvex]);

        // Sorting is stable, so at equal times the video fragment comes first.
        const fragments = [...videoParts.fragments, ...audioParts.fragments].sort((a, b) => a.seconds - b.seconds);
        const parts = [video.bytes.slice(video.ftyp.start, video.ftyp.end), moov];
        fragments.forEach((fragment, index) => {
            setUint32(fragment.moof, fragment.sequenceAt, index + 1);
            parts.push(fragment.moof, fragment.mdat);
        });
        return new Blob(parts, { type: 'video/mp4' });
    };

    // v.redd.it allows reddit.com pages to fetch the streams, as Reddit's own
    // player does, so no GM request is needed.
    const fetchFromPage = async (url, as) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return as === 'text' ? response.text() : response.arrayBuffer();
    };

    const bestRepresentation = (manifest, kind) => [...manifest.querySelectorAll('Representation')]
        .filter((rep) => rep.parentElement.getAttribute('contentType') === kind ||
            (rep.getAttribute('mimeType') || rep.parentElement.getAttribute('mimeType') || '').startsWith(`${kind}/`))
        .sort((a, b) => Number(b.getAttribute('bandwidth')) - Number(a.getAttribute('bandwidth')))[0] || null;

    const downloadStreams = async (base) => {
        try {
            const text = await fetchFromPage(`${base}/DASHPlaylist.mpd`, 'text');
            const manifest = new DOMParser().parseFromString(text, 'text/xml');
            const urlOf = (rep) => new URL(rep.querySelector('BaseURL')?.textContent.trim() || '', `${base}/`).href;
            const video = bestRepresentation(manifest, 'video');
            if (!video) throw new Error('no video stream listed');
            const audio = bestRepresentation(manifest, 'audio');
            const [videoBuffer, audioBuffer] = await Promise.all([
                fetchFromPage(urlOf(video)),
                audio ? fetchFromPage(urlOf(audio)) : null,
            ]);
            return audioBuffer ? mergeTracks(videoBuffer, audioBuffer) : new Blob([videoBuffer], { type: 'video/mp4' });
        } catch (error) {
            throw new Error(`Reddit only offers a ready-made MP4 for videos up to about 2 minutes, and combining this one's separate video and audio failed (${error.message})`);
        }
    };

    const download = (media) => (media.mp4 ? request(media.mp4, 'blob') : downloadStreams(media.streams));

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

    // `getMedia(forceFetch)` returns { mp4, streams, fromPage }. A packaged-MP4
    // URL read from the current page may have expired, so a failed download
    // from the page is retried once with freshly fetched media.
    const runDownload = async ({ info, getMedia }) => {
        if (running.has(info.postId)) return;
        running.add(info.postId);
        const filename = buildFilename(info);
        const name = (info.title || filename).replace(/[.!?]+$/, '');
        announce(`Downloading ${filename}`);
        notify(info.postId, 'Downloading', `${name}…`);

        try {
            const media = await getMedia(false);
            let blob;
            try {
                blob = await download(media);
            } catch (error) {
                if (!media.fromPage) throw error;
                blob = await download(await getMedia(true));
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
            getMedia: async (forceFetch) => {
                const onPage = forceFetch ? null : findMedia(post, info.postId);
                if (onPage) return { ...onPage, fromPage: true };
                return { ...(await fetchMedia(info.postId)), fromPage: false };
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
        return { info, getMedia: async () => ({ ...(await fetchMedia(info.postId)), fromPage: false }) };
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
