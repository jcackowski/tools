# Google Voice Mute Callers

Silences the ring for the callers you choose in Google Voice. Their calls still show up on screen and in the call list, and you can still answer them.

- **Mute button:** open a call, voicemail or message from a number and choose **Mute** at the top, next to the call button. Choose it again to unmute.
- **Muted label:** calls from muted callers are marked **Muted** in the call list.
- **Desktop notification:** still appears for a muted caller, but without a sound.

Only the ring is silenced. The rest of the tab, including the call itself if you answer, plays as normal.

## Install

Open [google-voice-mute-callers.user.js](https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/google-voice-mute-callers/google-voice-mute-callers.user.js) with [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) installed, then reload any open Google Voice tabs.

## Settings

The muted list is kept in your userscript manager, on this browser only, and changes carry over to other open Voice tabs.

The `CONFIG` object at the top of the script has one setting:

| Setting | What it does |
|---|---|
| `identifyMs` | How long a new ring stays silent while the script waits to learn who is calling (default: 1500 ms). If the caller isn't known by then, it rings. |

## Notes

- Only ringing in the browser is affected. Phones linked to your Voice number, and the Voice mobile app, still ring.
- Numbers are what's muted, not contacts. The call list shows only a contact's name, so if you mute one of a contact's numbers, calls from their other numbers get the **Muted** label too, though they still ring.
- Group conversations, short codes and callers with a hidden number have no Mute button.

## How it works

Voice plays its ring through an audio element marked `gv-id="inbound_ring"`, or `secondary_ring` for a second call during a call. The script wraps the browser's `play()` and mutes only those two. The caller comes from the incoming call card and, for contacts, from the announcement Voice makes for screen readers, which includes the number.
