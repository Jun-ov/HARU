# HARU

One day in one place: a PIN-locked journal, goals and to-dos, and focus sessions. *Haru* (하루) is Korean for "a day".

HARU opens in its own tab in Obsidian and works on computers, phones and tablets.

## What it does

- **Day:** your journal entry, goals, to-dos, focus timer and sessions for one day, on a 24-hour timeline.
- **Focus sessions:** time your work by type, take breaks, and add or correct sessions afterwards. You choose the types and their colors at the first start and in HARU's own Settings. A daily focus goal counts all of them. Session mode shows a full-screen timer with a graph and Pomodoro lengths you can change.
- **Dashboard:** the last 7, 30 or 90 days: daily totals, streak, the hours you focus in, your top five sessions, and open goals and to-dos.
- **Look back:** what you wrote and did on the same day in other years.
- **Send feedback:** the speech bubble above the settings icon, or the bottom of **Settings** on a phone. It goes straight to the developer.
- **iCloud Calendar (optional):** your events on the timeline of each day, read only.

## Start

1. Select the sun icon in the ribbon, or run **HARU: Open today** from the command palette.
2. Add the kinds of work you want to time, such as Study or Reading, and give each a color.
3. Choose a PIN of 6 to 32 digits for your journal.
4. Write, add a goal or to-do, or start a session. The timer, goals and to-dos work without the PIN. While the journal is locked, your entries and **Look back** are hidden.

On a phone, open Obsidian's file list and then the **HARU** folder: it holds **Dashboard**, **Day**, **Look back** and **Settings**. The ⋮ menu at the top has the same pages, and **Lock journal**.

Commands: **Open today**, **Open session mode**, **Start or stop focus**, **Lock journal**. To change the PIN, go to **Settings → HARU**.

> [!WARNING]
> A forgotten PIN cannot be recovered, and neither can the journal it protects.

## Your data

HARU keeps its records in a folder named `HARU` in your vault, so they stay when you uninstall the plugin. Include this folder in your backups. 

### On more than one device

HARU does not sync by itself: it uses whatever syncs your vault, and that service must copy `.json` files. In Obsidian Sync, turn on **Sync all other types** on every device. On a new device, let the vault finish syncing before you open HARU.

Changes that arrive while HARU is open are combined with yours. If you use two devices while one of them is offline, your sync service may keep only the file that was saved last, so let one device finish syncing before you write on the other.

| File | Contents | Encrypted |
| --- | --- | --- |
| `HARU/*.haru` | The four pages in the phone's file list, with nothing personal in them. HARU makes them again if you delete them | No |
| `HARU/diary.json` | Journal entries | Yes, with your PIN |
| `HARU/plans.json` | Goals and to-dos | **No** |
| `HARU/sessions.json` | Focus sessions, their names and types, and daily goals | **No** |
| `HARU/backup/` | The last good copy of each file | Same as the original |

Anyone who can open your vault folder can read your goals, to-dos and sessions. Keep anything private in the journal.

The journal is encrypted with AES-256-GCM, using a key made from your PIN with scrypt. It locks when you leave the tab or the window (on a phone, the app), and after 5 minutes without activity. A short PIN can be guessed by someone who has a copy of the file, so use a longer one for sensitive entries.

HARU reads and writes these files through Obsidian's Vault API and opens no other files. If a file is ever damaged, HARU does not open and changes nothing. Close Obsidian and copy the file from `HARU/backup` over it.

The plugin's own `data.json` holds your iCloud account name and the calendars you hid, if you connect iCloud.

## Network use

HARU makes network requests in two cases only: when you send feedback, and when you connect iCloud Calendar. There is no telemetry and no account.

### Feedback

When you write something in **Send feedback** and press **Send**, HARU sends that text and its own version number to the developer's server, `baro.baro-focus.workers.dev`, which runs on Cloudflare and is shared with the developer's other plugin, BARO. The server stores the text, the version and the time, and passes the text and version on to the developer through Telegram. Your name, vault, IP address and records are not stored with it, so the developer cannot reply unless you write how to reach you. Cloudflare sees your IP address, as with any web request, and it is used to limit how often one address can send.

### iCloud Calendar

If you connect it, HARU contacts Apple's iCloud calendar servers (`caldav.icloud.com` and the iCloud server Apple assigns to your account) to read your calendars and events, so that it can show them on the timeline. It sends your Apple account email and an app-specific password to sign in. It never adds, changes or deletes events.

- You need Obsidian 1.11.4 or later, and an [app-specific password](https://support.apple.com/102654) from Apple. Do not use your normal Apple password.
- The password is kept in Obsidian's secret storage, not in your vault.
- Events are kept in memory only.
- To connect or disconnect, open HARU and select the settings icon at the bottom of its sidebar, or **Settings** in the **HARU** folder on a phone.

## Build

`main.js` is made from the files in `src`. There is nothing to install.

```
npm run build
npm test
```

To install it by hand, copy `main.js`, `manifest.json` and `styles.css` to `.obsidian/plugins/haru` in your vault.

## License

HARU is **not open source**. It is free to install and use, and its source code is here to read and check, but you may not redistribute it or reuse its code without permission. See the [license](LICENSE). Versions 2.3.0 and 2.4.0 were released under the MIT License and stay under it.

HARU includes [ical.js](https://github.com/kewisch/ical.js) 2.2.1 by Philipp Kewisch and contributors, unchanged, under the [Mozilla Public License 2.0](licenses/ical.js-MPL-2.0.txt). Icons come from [Lucide](https://lucide.dev) through Obsidian and are not included here.
