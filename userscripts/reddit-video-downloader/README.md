# Reddit Video Downloader

Right-click a Reddit-hosted (v.redd.it) video and choose **Download video** to save it, with sound, as `subreddit-postId-title.mp4`. The menu appears on the video player and the post title, and on old Reddit also on the thumbnail and the expanded video, including videos expanded by Reddit Enhancement Suite.

Works on old and new Reddit, including www.reddit.com with the old layout (for example with Reddit Enhancement Suite), on post pages and listings.

The menu replaces the browser's right-click menu on those spots only. Right-click again while it's open to get the browser's menu. It works from the keyboard too: the menu key or Shift+F10 opens it, arrow keys move, Enter chooses and Escape closes. The menu is the shared [context-menu.js](../_shared/context-menu.js), which the userscript loads with `@require` from a tagged release.

Desktop notifications say when a download starts and when it's saved or fails, so you can switch tabs while it runs. Your browser may ask once to allow notifications from your userscript manager. To retry a failed download, right-click the video again.

No other software is needed. For YouTube and Facebook downloads with yt-dlp, see [YouTube yt-dlp Download](../youtube-yt-dlp-download/) and [Facebook yt-dlp Download](../facebook-yt-dlp-download/).

## Install

Open [reddit-video-downloader.user.js](https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/reddit-video-downloader/reddit-video-downloader.user.js) with [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) installed.

## How it works

Reddit stores video and audio as separate streams, but its new layout also lists ready-made MP4s with both. The script reads that list (fetching the post's new-layout page when you're on the old layout) and downloads the highest-quality MP4.

Reddit only makes ready-made MP4s for videos up to about 2 minutes. For longer ones, the script downloads the best separate video and audio streams and combines them into one MP4 in the browser, without re-encoding. If that fails, the notification says so and why.

Only v.redd.it videos are supported, not YouTube, Imgur or other embeds.
