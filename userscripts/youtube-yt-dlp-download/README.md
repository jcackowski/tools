# YouTube yt-dlp Download

Right-click a YouTube video and choose **Download with yt-dlp** to download it on your PC with [yt-dlp](https://github.com/yt-dlp/yt-dlp): MP4, up to 1080p, saved to `Downloads\yt-dlp`. This works on the video player (watch pages and Shorts) and on any video thumbnail or title link. The script doesn't change YouTube's page.

On the player, right-click again for YouTube's own player menu (Loop, Copy video URL, Stats for nerds…), and once more for the browser's. On a thumbnail, right-click again for the browser's menu. The menu works from the keyboard too: the menu key or Shift+F10 opens it, arrow keys move, Enter chooses and Escape closes. It's the shared [context-menu.js](../_shared/context-menu.js), which the userscript loads with `@require` from a tagged release.

Windows only. YouTube doesn't offer full-quality downloads a browser can save directly, so the script hands the video to yt-dlp through a small helper.

## Install

1. Install the helper: paste this into PowerShell.
   ```powershell
   irm https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/yt-dlp-handler/install.ps1 | iex
   ```
   It installs yt-dlp, Deno and FFmpeg with winget if they're missing, saves the helper to `%LOCALAPPDATA%\yt-dlp-handler`, and adds a `ytdlp:` link type for your Windows user (no admin needed). [Read install.ps1](../_shared/yt-dlp-handler/install.ps1) first if you like. Run the same command again to update the helper. The [Facebook yt-dlp Download](../facebook-yt-dlp-download/) script uses the same helper.
2. Install the userscript: open [youtube-yt-dlp-download.user.js](https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/youtube-yt-dlp-download/youtube-yt-dlp-download.user.js) with [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) installed.

The first download asks to open **yt-dlp**. You can allow it permanently for youtube.com. Every download opens a message naming the video: a Windows notification should follow within a few seconds, and if none does, the helper from step 1 isn't installed. The page can't detect that itself. The message comes from the shared [notifications.js](../_shared/notifications.js), which the userscript loads with `@require` from a tagged release.

## Using it

- Downloads run in the background, with no window. Each video gets one Windows notification with a progress bar that turns into **Saved** when done. Clicking the Saved pop-up shows the file in File Explorer. This doesn't work from the notification centre, a Windows limitation for scripts like this.
- A video that's already in `Downloads\yt-dlp` (matched by the `[video ID]` at the end of its file name) isn't downloaded again; you get an **Already downloaded** notification instead.
- When a download fails, the notification says why, and clicking it opens a log with yt-dlp's full output. Logs are kept only for failures, in `%LOCALAPPDATA%\yt-dlp-handler\logs` (the newest 20).
- Videos sent while one is downloading are queued (up to 20). Sending the same video again is ignored.
- Keep yt-dlp current with `yt-dlp -U` or `winget upgrade yt-dlp.yt-dlp`. YouTube changes often break older versions.

## Security

Any web page can open a `ytdlp:` link, so the helper accepts only an 11-character YouTube video ID or a numeric Facebook video ID and builds the download URL itself. Nothing else from the link reaches yt-dlp. At worst, a page can start downloads of YouTube or Facebook videos.

## Uninstall

```powershell
irm https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/_shared/yt-dlp-handler/uninstall.ps1 | iex
```

Then remove the userscript. yt-dlp, Deno and FFmpeg stay installed; remove them with `winget uninstall` if you no longer need them.
