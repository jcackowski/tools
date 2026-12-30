# Google Fi Calls Panel

Google Fi splits texting and calling across two sites. This puts them back in one tab, by adding Fi's web calls and voicemail to [Google Messages for web](https://messages.google.com/web/conversations) as a panel on the right.

![Google Messages with a conversation open and a list of recent calls in a panel on the right](screenshot.png)

- **Calls button:** the phone button at the top right shows or hides the panel. A green dot marks a call in progress, so you can hide the panel while you talk.
- **Calls menu and audio settings:** while the panel is open, these buttons sit beside the calls button. They replace the calls page's own header, which is hidden.
- **Calling from a conversation:** Messages' own call button opens in the panel instead of a new tab. Google asks you to confirm before it calls. **Call** and **Voicemail** in the Messages menu open there too.
- **Incoming calls:** the panel opens by itself when a call comes in, and the tab's title shows who is calling.
- **Resizing:** drag the panel's left edge, or double-click it to switch between normal and wide. With the keyboard, focus the edge and use the left and right arrow keys, Home and End.

## Install

Open [google-fi-calls-panel.user.js](https://raw.githubusercontent.com/jcackowski/tools/main/userscripts/google-fi-calls-panel/google-fi-calls-panel.user.js) with [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/) installed, then reload any open Messages tabs.

You need a Google Fi number with web calls turned on, and to be signed in to the same Google account on Messages.

## Settings

The panel starts open, then remembers its width and whether you left it open. Both are kept in your userscript manager.

The `CONFIG` object at the top of the script sets the sizes, in pixels:

| Setting | What it does |
|---|---|
| `defaultWidth`, `wideWidth` | The two widths that double-clicking the edge switches between (default: 400 and 600). |
| `minWidth`, `maxWidth` | How narrow and wide the panel can be made (default: 320 and 800). |
| `minMessagesWidth` | The space Messages keeps for itself (default: 680). In windows too narrow for both, the panel lies over Messages instead of beside it. |
| `keyboardStep` | How far each arrow key press moves the edge (default: 20). |

## Notes

- These are Google's two sites side by side. Calls and texts aren't merged into one history.
- The panel is hidden on Messages' settings and pairing pages, unless a call is in progress.
- Ringing and desktop notifications are Google's own settings. Open the calls menu, then **Settings**, and turn on **Ring for incoming calls** and **Incoming calls**.
- Google allows web calls in one tab at a time. If the panel asks **Make & receive calls from the web here?**, choose **Use here**.
- Declining a call in the panel stops it ringing there, but not on your phone.
- Reloading or closing the Messages tab ends a call.
- If the calls page can't be shown, for example because you're signed out, the panel has a link to open it in a new tab.

## How it works

The panel is Google's own calls page, `messages.google.com/fiwebcalls/`, in an iframe. It shares an origin with Messages, so it uses the same sign-in and the script can see when a call starts or ends. Hiding the panel leaves the iframe running, so calls continue. Messages opens calls with `window.open()`, and the script sends those links to the panel.
