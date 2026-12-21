# Facebook Declutter

Collapses sponsored posts, the Reels carousel, and posts from Pages and people you don't follow, in the Facebook feed to a thin bar such as "Ad — Advertiser (click to show)", "Reels (click to show)" or "Not followed — Page (click to show)". Click the bar to show the post, and click it again to collapse it. It can also hide the Stories band above the feed and the People you may know carousel.

## Install

Open [facebook-declutter.user.js](https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/facebook-declutter/facebook-declutter.user.js) with [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) installed.

## Settings

Turn each category on or off from the script manager's toolbar menu on a Facebook tab. ✅ means on. Changes apply straight away, without a reload, and carry over to other tabs. The menu is the shared [settings.js](../_shared/settings.js), which the userscript loads with `@require` from a tagged release.

| Menu entry | What it does |
|---|---|
| Hide ads | Collapses posts labelled "Ad" or "Sponsored". On by default. |
| Show bars for hidden ads | Shows the "click to show" bar in place of each hidden ad. Turn it off to remove hidden ads from view entirely. On by default. |
| Hide Reels carousels | Collapses the "Reels" carousel of short videos in the feed. A friend's shared reel is left alone. On by default. |
| Show bars for hidden Reels carousels | The same, for hidden Reels carousels. On by default. |
| Hide posts from Pages you don't follow | Collapses posts with a **Follow** button next to the author's name. On by default. |
| Show bars for hidden unfollowed posts | The same, for hidden posts from Pages you don't follow. On by default. |
| Hide Stories | Hides the Stories band above the feed outright, with no bar. On by default. |
| Hide People you may know | Hides the People you may know carousel in the feed outright, with no bar. On by default. |

The `CONFIG` object at the top of the script holds the rest:

| Setting | What it does |
|---|---|
| `adLabels` | Byline words that mark a post as an ad (default: `Ad`, `Sponsored`). Add the words your Facebook language uses. |
| `followLabels` | Button text that marks a post from a Page or person you don't follow (default: `Follow`). |
| `logUnlabelledOutboundPosts` | Logs posts that have an outbound `l.facebook.com/l.php` link but are neither an ad nor unfollowed to the console. |

## How it detects posts

- **Ads:** Facebook draws the "Ad" / "Sponsored" byline as an SVG `<use>` that points through a chain of about a dozen more `<use>` references to a `<text>` element in a hidden SVG store. Organic posts' bylines resolve the same way to their timestamp. The script follows each chain in a post's links to its text and collapses the post when that text is an ad label. It doesn't depend on Facebook's class names or SVG ids.
- **Reels carousel:** a feed post with a `role="grid"` holding at least two links to `/reel/` pages. A friend's shared reel, and a video post opened in the comments dialog, have `/reel/` links but no grid, so they don't match.
- **Stories:** the band above the feed is a `role="region"` whose `role="grid"` holds links to `/stories/` pages. It isn't a feed post, so a CSS rule hides it while the setting is on.
- **People you may know:** a feed post with links to `/friends/suggestions/` pages. A CSS rule hides it outright, with no bar, while the setting is on.
- **Not followed:** suggested posts from Pages and people you don't follow have a **Follow** button inside the post's heading, next to the name. Ads, friends' posts and Pages you follow don't.

## Notes

- Only the main feed is covered. Right-column sponsored boxes, Marketplace and the Reels page are not.
- Posts suggested from groups you haven't joined are only collapsed if they show a **Follow** button.
- Most ads also have an outbound `l.facebook.com/l.php` link. If console lines from `logUnlabelledOutboundPosts` start appearing for posts that are ads, Facebook has changed how it draws the label.
- Posts are collapsed with an attribute and CSS rather than removed, so Facebook's feed keeps scrolling normally.
