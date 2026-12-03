# Facebook Ad Hider

Collapses sponsored posts in the Facebook feed to a thin "Ad hidden — Advertiser" bar. Click the bar to show the post, and click it again to collapse it.

## Install

Open [facebook-ad-hider.user.js](https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/facebook-ad-hider/facebook-ad-hider.user.js) with [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) installed.

## Settings

Set in the `CONFIG` object at the top of the script.

| Setting | What it does |
|---|---|
| `labels` | Byline words that mark a post as an ad (default: `Ad`, `Sponsored`). Add the words your Facebook language uses. |
| `logUnlabelledOutboundPosts` | Logs posts that have an outbound `l.facebook.com/l.php` link but no ad label to the console. |

## How it detects ads

Facebook draws the "Ad" / "Sponsored" byline as an SVG `<use>` that points through a chain of about a dozen more `<use>` references to a `<text>` element in a hidden SVG store. Organic posts' bylines resolve the same way to their timestamp. The script follows each chain in a post's links to its text and collapses the post when that text is an ad label. It doesn't depend on Facebook's class names or SVG ids.

## Notes

- Only the main feed is covered. Right-column sponsored boxes, Marketplace and Reels are not.
- Every ad seen so far also had an outbound `l.facebook.com/l.php` link. If console lines from `logUnlabelledOutboundPosts` start appearing for posts that are ads, Facebook has changed how it draws the label.
- Posts are collapsed with an attribute and CSS rather than removed, so Facebook's feed keeps scrolling normally.
