# Pinterest Declutter

Removes promoted pins and shopping pins from the Pinterest home feed, search results and related pins, and hides the sign-up prompts Pinterest shows when you're logged out. Removed pins leave no gap: the grid lays out as if they were never there.

## Install

Open [pinterest-declutter.user.js](https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/pinterest-declutter/pinterest-declutter.user.js) with [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) installed.

## Settings

Turn each part on or off from the script manager's toolbar menu on a Pinterest tab. ✅ means on. Changes carry over to other tabs. The pin settings apply to pins loaded after the change, so reload the page to apply them to pins already shown. The menu is the shared [settings.js](../_shared/settings.js), which the userscript loads with `@require` from a tagged release.

| Menu entry | What it does |
|---|---|
| Hide promoted pins | Removes ads: pins labelled "Sponsored", including third-party ad slots. On by default. |
| Hide shopping pins | Removes product pins (the ones with a price-tag icon) and shop modules such as "Shop christmas gifts". On by default. |
| Hide sign-up prompts when logged out | Hides the full-page "Welcome to Pinterest" sign-up modal and the bottom-right "You are signed out" box, and lets the page scroll again. On by default. |

The `CONFIG` object at the top of the script holds the rest:

| Setting | What it does |
|---|---|
| `adLabels` | Byline words that mark an ad (default: `Sponsored`, `Promoted`). Used only for the console check below. |
| `logAdsThatGetThrough` | Logs a grid pin whose byline says "Sponsored" to the console. |

## How it detects pins

Pinterest's grid positions each pin from its measured height and never re-measures, so a pin hidden with CSS would leave a hole. The script instead removes pins from Pinterest's data as the page parses it (`JSON.parse`), before the grid sees them.

- **Shopping pins** have `is_eligible_for_pdp: true`. Shop modules are stories whose `story_type` contains `shop`.
- **Ads** have `is_promoted: true`, but Pinterest sends that and the other ad fields under random 8-character names, or encrypted into one string, and only restores them after parsing. The script recognises ads by shape instead: one of those fields set to `true` or holding an object, an encrypted string over 1,000 characters (an organic pin's is about 300, an ad's over 3,000), an ad id where organic pins have numeric ones, or a call-to-action button ("Learn more", "Shop now"), which organic pins almost never have.
- **Sign-up prompts** are hidden with CSS.

## Notes

- The script has to run in the page's own JavaScript context, so it uses `@inject-into page` (Violentmonkey) and `unsafeWindow`.
- If `[Pinterest Declutter] Promoted pin got through` lines appear in the console, Pinterest has changed how it marks ads.
- The pin open at `/pin/<id>/` is never removed, so a direct link to a product pin still opens.
