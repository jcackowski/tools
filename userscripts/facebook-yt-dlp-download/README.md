# Facebook yt-dlp Download

Right-click a Facebook video and choose **Download with yt-dlp** to download it on your PC with [yt-dlp](https://github.com/yt-dlp/yt-dlp): MP4, up to 1080p, saved to `Downloads\yt-dlp`. This works on videos in the feed, on Reels and on video pages (`facebook.com/watch/?v=...`).

The menu replaces the browser's right-click menu on videos only. Right-click again while it's open to get the browser's menu. It works from the keyboard too: the menu key or Shift+F10 opens it, arrow keys move, Enter chooses and Escape closes. The menu is the shared [context-menu.js](../_shared/context-menu.js), which the userscript loads with `@require` from a tagged release.

Windows only. Public videos only for now: videos that need you to be logged in to Facebook fail with a notification. Ads can't be downloaded.

## Install

1. Install the helper: paste this into PowerShell.
   ```powershell
   irm https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/yt-dlp-handler/install.ps1 | iex
   ```
   It installs yt-dlp, Deno and FFmpeg with winget if they're missing, saves the helper to `%LOCALAPPDATA%\yt-dlp-handler`, and adds a `ytdlp:` link type for your Windows user (no admin needed). [Read install.ps1](../_shared/yt-dlp-handler/install.ps1) first if you like. It's the same helper the [YouTube yt-dlp Download](../youtube-yt-dlp-download/) script uses; run the command again to update it.
2. Install the userscript: open [facebook-yt-dlp-download.user.js](https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/facebook-yt-dlp-download/facebook-yt-dlp-download.user.js) with [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) installed.

The first download asks to open **yt-dlp**. You can allow it permanently for facebook.com. Every download opens a message: a Windows notification should follow within a few seconds, and if none does, the helper from step 1 isn't installed. The page can't detect that itself. The message comes from the shared [notifications.js](../_shared/notifications.js).

## Using it

- Downloads run in the background, with no window. Each video gets one Windows notification with a progress bar that turns into **Saved** when done. Clicking the Saved pop-up shows the file in File Explorer.
- Facebook's view and reaction counts are left out of the file name, and long post text is cut short. The file name ends with the video's ID in brackets; a video that's already in `Downloads\yt-dlp` isn't downloaded again.
- When a download fails, the notification says why, and clicking it opens a log with yt-dlp's full output.
- Videos sent while one is downloading are queued (up to 20), together with YouTube downloads.

## Security

Any web page can open a `ytdlp:` link, so the helper accepts only a numeric Facebook video ID (or an 11-character YouTube video ID) and builds the download URL itself. Nothing else from the link reaches yt-dlp. At worst, a page can start downloads of Facebook or YouTube videos.

## Uninstall

```powershell
irm https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/yt-dlp-handler/uninstall.ps1 | iex
```

This removes the helper for the YouTube script too. Then remove the userscript.
