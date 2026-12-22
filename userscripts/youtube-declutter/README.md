# YouTube Declutter

Trims YouTube down to the parts you use: hides unused sidebar sections, the home feed's topic chips, channel banners and a few other extras, keeps the subscriptions list fully expanded, and opens Shorts in the normal video player.

## Install

Open [youtube-declutter.user.js](https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/youtube-declutter/youtube-declutter.user.js) with [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) installed.

## Settings

Turn each feature on or off from the script manager's toolbar menu on a YouTube tab. ✅ means on. All are on by default. Changes apply straight away, without a reload, and carry over to other tabs. The menu is the shared [settings.js](../_shared/settings.js), which the userscript loads with `@require` from a tagged release.

| Menu entry | What it does |
|---|---|
| Hide Home and Shorts in the sidebar | Hides Home and Shorts. |
| Hide More from YouTube in the sidebar | Hides Premium, YouTube TV, YouTube Music, YouTube Kids and Labs in the **More** group. |
| Hide Explore in the sidebar | Hides Movies & TV, Music, Live, Gaming and everything else in the **More** group. With this and the setting above on, the whole group is hidden. |
| Hide Report history in the sidebar | Hides the Report history link. |
| Trim the You section to History | Hides everything in the **You** section, including **Show more**, except the links in `youSectionKeep`. |
| Expand the subscriptions list | Opens the full subscriptions list in the sidebar. **Show less** still collapses it. |
| Hide the sidebar footer | Hides the footer links under the sidebar. |
| Hide topic chips above the home feed | Hides the topic chips above the home feed. |
| Hide the Create button | Hides the **Create** button in the top bar. |
| Hide channel banners | Hides the banner image on channel pages. The channel's name, avatar and Subscribe button stay. |
| Hide the Playables shelf | Hides the mini-game shelf in the home feed. |
| Stop dimming behind side panels | Stops the page dimming behind side panels on the watch page. |
| Open Shorts in the normal player | Opens Shorts at `/watch?v=<id>` in the normal player. |

The `CONFIG` object at the top of the script holds `youSectionKeep`, the links kept in the **You** section when trimming is on (default: History only).

## Notes

- Sidebar entries and groups are matched by their links, not by their position, so they stay hidden if YouTube reorders the sidebar. Shorts has no link, so it is matched by its title.
- **Show more** under Subscriptions is clicked once when the sidebar first appears, and again when the setting is turned on. If you collapse the list, it stays collapsed until the next full page load. Turning the setting off doesn't collapse it.
- The Create button is matched by its `Create` label, so it only hides when YouTube is set to English.
- Shorts are switched to the watch page without reloading. A Short opened directly shows the Shorts player for a moment first. Going Back onto a Shorts page leaves it in the Shorts player.
