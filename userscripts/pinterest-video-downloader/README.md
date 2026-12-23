# Pinterest Video Downloader

Right-click a Pinterest video and choose **Download video** to save it, with sound, as `pinterest-pinId-title.mp4`. The menu appears on videos in feeds and search as well as on an open pin.

The menu replaces the browser's right-click menu on videos only. Right-click again while it's open to get the browser's menu. It works from the keyboard too: the menu key or Shift+F10 opens it, arrow keys move, Enter chooses and Escape closes. The menu is the shared [context-menu.js](../_shared/context-menu.js), which the userscript loads with `@require` from a tagged release.

Desktop notifications say when a download starts and when it's saved or fails, so you can switch tabs while it runs. Your browser may ask once to allow notifications from your userscript manager. To retry a failed download, right-click the video again.

No other software is needed.

## Install

Open [pinterest-video-downloader.user.js](https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/pinterest-video-downloader/pinterest-video-downloader.user.js) with [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) installed.

## How it works

Pinterest plays its videos from streams, but for most it also has a ready-made MP4 with sound. The script reads the stream's address from the page, works out where the MP4 would be and downloads it.

For videos without one, it downloads the best separate video and audio streams and combines them into one MP4 in the browser, without re-encoding.

When you're logged out, Pinterest leaves the title and pin number out of videos in search and feeds, so those files are named with part of the video's own ID instead. Open the pin first to get the title.

Only videos hosted by Pinterest are supported, not embedded YouTube, Vimeo or other players.
