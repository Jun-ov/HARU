# Changelog

## 2.5.0

- HARU now works on phones and tablets as well as computers. It reads and writes its files through Obsidian's Vault API, and nothing in it needs a computer any more. Your files and your PIN stay the same, and version 2.4.1 can still open them.
- On a phone, the **HARU** folder in Obsidian's file list holds Dashboard, Day, Look back and Settings. Choose one to open that page. The same pages, and **Lock journal**, are in the ⋮ menu at the top.
- **Look back** is now hidden completely while the journal is locked, including the goals and focus time of past years.
- A layout made for phone screens.
- Changes that arrive through sync while HARU is open appear by themselves. They are combined with yours instead of being overwritten, and if one journal entry was changed in two places, both versions are kept in it.
- HARU keeps the last good copy of each file in `HARU/backup`.
- A save that fails is tried again until it works.

## 2.4.1

- HARU is no longer open source. It is still free to install and use, and the source code can still be read, but it may not be redistributed or reused without permission. See the LICENSE file. Versions 2.3.0 and 2.4.0 stay under the MIT License.
- Nothing in the app itself has changed.

## 2.4.0

- Choose your own focus types. The first start asks what you want to time and in which colors, and HARU's Settings lets you add, rename, recolor and delete types later. If you already have sessions, you keep Academic and Project and nothing you recorded changes.
- Deleting a type keeps the sessions recorded with it.
- The Academic goal is now the Focus goal, and it counts all focus time, not only Academic. Earlier days are counted this way too.
- The focus timer card has more room.
- Cleaned up styles after the Obsidian community review. Today is marked with a slightly different line in the calendar and the week.
- The release can now be built from source and checked: `npm run build`, with build attestations on the release files.
- The README explains how HARU reads and writes its files.

## 2.3.0

- First public release: a PIN-locked journal, goals and to-dos, focus sessions, a dashboard, a look back at other years, and an optional read-only iCloud Calendar.
