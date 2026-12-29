# YouTube Declutter

Replaces YouTube's sidebar with a short one holding only You, History and your subscriptions, and hides the home feed's topic chips, channel banners and a few other extras.

## Install

Open [youtube-declutter.user.js](https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/youtube-declutter/youtube-declutter.user.js) with [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) installed.

## Settings

Turn each feature on or off from the script manager's toolbar menu on a YouTube tab. ✅ means on. All are on by default. Changes apply straight away, without a reload, and carry over to other tabs. The menu is the shared [settings.js](../_shared/settings.js), which the userscript loads with `@require` from a tagged release.

| Menu entry | What it does |
|---|---|
| Custom Sidebar | Replaces YouTube's sidebar with You, History, Subscriptions and the full list of channels you're subscribed to. |
| Hide topic chips above the home feed | Hides the topic chips above the home feed. |
| Hide the Create button | Hides the **Create** button in the top bar. |
| Hide channel banners | Hides the banner image on channel pages. The channel's name, avatar and Subscribe button stay. |
| Hide the Playables shelf | Hides the mini-game shelf in the home feed. |

## Notes

- Channels are in YouTube's own order, each with its avatar. A blue dot marks channels with new videos, and **Live** marks channels streaming now.
- The custom sidebar also appears in the panel the menu button opens on the watch page.
- It's built from the data behind YouTube's own sidebar, so there's nothing to sign in to. New-video dots and Live labels are as fresh as YouTube's own, which can mean the last full page load.
- The last list is kept in the script manager's storage and shown straight away on a fresh page load, while YouTube starts up. Until the live list replaces it, new-video dots can be out of date, **Live** labels are missing and links do a full page load. It's only shown to the account it was saved from.
- If that data can't be read, for example when signed out, YouTube's sidebar stays.
- The script has to run in the page's own JavaScript context, so it uses `@inject-into page` (Violentmonkey) and `unsafeWindow`.
- The Create button is matched by its `Create` label, so it only hides when YouTube is set to English.
