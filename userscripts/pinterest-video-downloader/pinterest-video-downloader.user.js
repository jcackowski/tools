// ==UserScript==
// @name         Pinterest Video Downloader
// @namespace    github.com/jcackowski/tools
// @version      0.1.0
// @description  Right-click a Pinterest video to download it, with sound, as an MP4.
// @author       Jay Cackowski
// @homepageURL  https://github.com/jcackowski/tools
// @supportURL   https://github.com/jcackowski/tools/issues
// @license      MIT
// @icon         https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/icon.svg
// @match        https://*.pinterest.com/*
// @connect      v1.pinimg.com
// @grant        GM_xmlhttpRequest
// @grant        GM_notification
// @require      https://raw.githubusercontent.com/jcackowski/tools/context-menu-v1.1.0/userscripts/_shared/context-menu.js#sha256=76ba5d6656c5348c366808442486c45cbadee66e1e9dae0229da51ad23387b4c
// @inject-into  page
// @downloadURL  https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/pinterest-video-downloader/pinterest-video-downloader.user.js
// @updateURL    https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/pinterest-video-downloader/pinterest-video-downloader.user.js
// ==/UserScript==

/*
 * How it works
 * - Pinterest's <video> elements play from blob: addresses. The real address,
 *   an HLS playlist on v1.pinimg.com, is in the `src` prop of the React
 *   component around the element, so it is read from there. That needs the
 *   page's own view of its elements, hence @inject-into page.
 * - Most videos also exist as one MP4 with sound, at one of two addresses that
 *   follow from the playlist's (see mp4Urls). Those are tried first.
 * - The rest exist only as separate video and audio streams. The best ones in
 *   the playlist are downloaded and merged into one MP4 in the browser (see
 *   "merging" below).
 * - Downloads start from a right-click menu (_shared/context-menu.js) on a
 *   video. Desktop notifications report the start and the result.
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
                        resolve(responseType === 'text' ? res.responseText : res.response);
                    } else {
                        reject(new Error(`HTTP ${res.status}`));
                    }
                },
                onerror: () => reject(new Error('network error')),
                ontimeout: () => reject(new Error('timed out')),
            });
        });

    // ---------------------------------------------------------------- merging

    // Pinterest's streams are CMAF files: fragmented MP4s with one track each,
    // whose fragments (moof + mdat) address their media data relative to the
    // moof. They are merged into one two-track fragmented MP4 by joining the
    // two track headers and interleaving the fragments by start time. The
    // media data itself is copied unchanged.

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

    // -------------------------------------------------------------- download

    // Videos are stored under .../hls/<path>/<hash>.m3u8, or <hash>_v2.m3u8.
    const PLAYLIST = /^https:\/\/v1\.pinimg\.com\/videos\/.+\/([0-9a-f]{32})\w*\.m3u8$/;

    // Where a ready-made MP4 of the same video may be. Missing ones return 403.
    const mp4Urls = (playlist) => {
        const base = playlist.replace(/(\/[0-9a-f]{32})\w*\.m3u8$/, '$1');
        return [`${base.replace('/hls/', '/720p/')}.mp4`, `${base.replace('/hls/', '/expMp4/')}_720w.mp4`];
    };

    const playlistLines = async (url) => (await request(url, 'text')).split(/\r?\n/).map((line) => line.trim());

    // The playlist lists variants as a #EXT-X-STREAM-INF line followed by an
    // address. H.264 is preferred because it plays everywhere.
    const findStreams = async (playlist) => {
        const lines = await playlistLines(playlist);
        const variants = lines.flatMap((line, index) => (line.startsWith('#EXT-X-STREAM-INF:') ? [{
            bandwidth: Number(line.match(/[:,]BANDWIDTH=(\d+)/)?.[1] || 0),
            isH264: /CODECS="[^"]*avc1/.test(line),
            audioGroup: line.match(/[:,]AUDIO="([^"]+)"/)?.[1],
            url: new URL(lines[index + 1], playlist).href,
        }] : []));
        const best = variants.sort((a, b) => b.isH264 - a.isH264 || b.bandwidth - a.bandwidth)[0];
        if (!best) throw new Error('no video stream listed');
        const audio = best.audioGroup && lines.find((line) => line.startsWith('#EXT-X-MEDIA:TYPE=AUDIO') &&
            line.includes(`GROUP-ID="${best.audioGroup}"`))?.match(/[:,]URI="([^"]+)"/)?.[1];
        if (best.audioGroup && !audio) throw new Error('no audio stream listed');
        return { video: best.url, audio: audio ? new URL(audio, playlist).href : null };
    };

    // A stream's playlist lists byte ranges of a single file, whose name can
    // differ from the playlist's. That file is downloaded whole.
    const fetchStream = async (url) => {
        const lines = await playlistLines(url);
        const header = lines.find((line) => line.startsWith('#EXT-X-MAP:'))?.match(/[:,]URI="([^"]+)"/)?.[1];
        const files = new Set([header, ...lines.filter((line) => line && !line.startsWith('#'))]);
        if (!header || files.size !== 1) throw new Error('unsupported stream format');
        return request(new URL(header, url).href, 'arraybuffer');
    };

    const downloadStreams = async (playlist) => {
        const { video, audio } = await findStreams(playlist);
        const [videoBuffer, audioBuffer] = await Promise.all([fetchStream(video), audio ? fetchStream(audio) : null]);
        return audioBuffer ? mergeTracks(videoBuffer, audioBuffer) : new Blob([videoBuffer], { type: 'video/mp4' });
    };

    const download = async (playlist) => {
        for (const url of mp4Urls(playlist)) {
            try {
                return await request(url, 'blob');
            } catch { /* no MP4 there */ }
        }
        return downloadStreams(playlist);
    };

    // ------------------------------------------------------------ file saving

    const slugify = (text) =>
        text
            .normalize('NFKD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/[^\p{L}\p{N}]+/gu, '_')
            .slice(0, 60)
            .replace(/^_+|_+$/g, '');

    const buildFilename = ({ id, title }) => ['pinterest', id, slugify(title)].filter(Boolean).join('-') + '.mp4';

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
            liveRegion.className = 'pvd-sr-only';
            document.body.append(liveRegion);
        }
        liveRegion.textContent = '';
        setTimeout(() => {
            liveRegion.textContent = message;
        }, 50);
    };

    // ---------------------------------------------------------- notifications

    // Desktop notifications say when a download starts, is saved or fails, so
    // you can switch tabs while it runs. The playlist address is the tag, so
    // each one replaces the last for that video.
    const notify = (playlist, title, text) => {
        if (typeof GM_notification !== 'function') return;
        GM_notification({ title, text, tag: playlist, onclick: () => window.focus() });
    };

    const running = new Set();

    const runDownload = async (video) => {
        const { playlist } = video;
        if (running.has(playlist)) return;
        running.add(playlist);
        const filename = buildFilename(video);
        const name = (video.title || filename).replace(/[.!?]+$/, '');
        announce(`Downloading ${filename}`);
        notify(playlist, 'Downloading', `${name}…`);

        try {
            saveBlob(await download(playlist), filename);
            announce(`Saved ${filename}`);
            notify(playlist, 'Saved', filename);
        } catch (error) {
            announce(`Download failed: ${error.message}. Right-click the video to try again.`);
            notify(playlist, 'Download failed', `${name}: ${error.message}. Right-click the video to try again.`);
        } finally {
            running.delete(playlist);
        }
    };

    // -------------------------------------------------------- finding videos

    // The props of the React components around an element, nearest first.
    // Firefox hides page-set properties behind wrappedJSObject.
    const MAX_DEPTH = 40;
    const propsAround = function* (element) {
        const raw = element.wrappedJSObject || element;
        const key = Object.keys(raw).find((name) => name.startsWith('__reactFiber$'));
        let fiber = key && raw[key];
        for (let depth = 0; fiber && depth < MAX_DEPTH; depth++, fiber = fiber.return) {
            if (fiber.memoizedProps && typeof fiber.memoizedProps === 'object') yield fiber.memoizedProps;
        }
    };

    const describe = (video) => {
        let playlist = null;
        let pinId = null;
        let title = null;
        for (const props of propsAround(video)) {
            if (!playlist && typeof props.src === 'string' && PLAYLIST.test(props.src)) playlist = props.src;
            if (!pinId && typeof props.pinId === 'string') pinId = props.pinId;
            const pin = props.pinKey?.data;
            if (!title && pin) title = pin.title || pin.grid_title;
        }
        if (!playlist) return null;
        // In a grid the title comes from the pin's data. The open pin's is the
        // page heading.
        if (!video.closest('[data-grid-item]') || video.closest('[data-test-id="CloseupMainPin"]')) {
            pinId = location.pathname.match(/^\/pin\/(?:[^/]*--)?(\d+)/)?.[1] || pinId;
            title = document.querySelector('h1')?.textContent || title;
        }
        // Logged out, pins have long opaque ids; the video's own is used then.
        const id = /^\d+$/.test(pinId || '') ? pinId : playlist.match(PLAYLIST)[1].slice(0, 12);
        return { playlist, id, title: (title || '').trim() };
    };

    const contains = (video, x, y) => {
        const box = video.getBoundingClientRect();
        return box.width > 0 && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    };

    // Overlays such as links and buttons cover the videos, so the video is
    // looked up by position. The page header and dialogs can also be over a
    // video without being part of it, and text fields keep the browser's menu.
    const NOT_VIDEO = 'header, input, textarea, [contenteditable="true"]';

    const videoAt = (event) => {
        if (event.target.closest(NOT_VIDEO)) return null;
        const fromKeyboard = event.button !== 2;
        const scope = event.target.closest('[data-grid-item], [role="dialog"]') || document;
        const video = [...scope.querySelectorAll('video')].find((candidate) => (
            candidate === event.target || (fromKeyboard && candidate.parentElement?.contains(event.target)) ||
            contains(candidate, event.clientX, event.clientY)));
        return video ? describe(video) : null;
    };

    // -------------------------------------------------------------- the menu

    // Pinterest's dark mode shows as a dark page background, on whichever
    // wrapper has one.
    const pageIsDark = () => {
        for (let node = document.querySelector('[data-test-id="max-width-container"]') || document.body; node; node = node.parentElement) {
            const [r, g, b, alpha = 1] = (getComputedStyle(node).backgroundColor.match(/[\d.]+/g) || []).map(Number);
            if (r !== undefined && alpha >= 0.5) return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
        }
        return false;
    };

    contextMenu?.attach({
        label: 'Video',
        resolve: videoAt,
        items: [{ label: 'Download video', onSelect: runDownload }],
        theme: () => (pageIsDark() ? 'dark' : 'light'),
    });

    // ----------------------------------------------------------------- styles

    const style = document.createElement('style');
    style.textContent = `
        .pvd-sr-only {
            position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px;
            overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
        }
    `;
    document.head.append(style);
})();
