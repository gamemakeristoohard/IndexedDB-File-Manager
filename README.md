<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="icon.png">
  <source media="(prefers-color-scheme: light)" srcset="icon-light-mode.png">
  <img src="icon-light-mode.png" alt="" width="96" height="96">
</picture>

# IndexedDB File Explorer

**Give your players a real file explorer for their browser game saves.**

Browse, back up, restore and mod the files that web games keep in IndexedDB,
straight from the browser. Built for BrowserFS games and web ports, and it
handles any other IndexedDB data too.

[![Live demo](https://img.shields.io/badge/live_demo-open-1f74d6?style=for-the-badge)](https://gamemakeristoohard.github.io/IndexedDB-File-Manager/)
![No build step](https://img.shields.io/badge/no_build_step-drop_in-2e7d32?style=for-the-badge)
![BrowserFS compatible](https://img.shields.io/badge/BrowserFS-compatible-e0a526?style=for-the-badge)
[![GitHub stars](https://img.shields.io/github/stars/gamemakeristoohard/IndexedDB-File-Manager?style=for-the-badge&logo=github)](https://github.com/gamemakeristoohard/IndexedDB-File-Manager/stargazers)

[Live demo](https://gamemakeristoohard.github.io/IndexedDB-File-Manager/) ·
[Features](#-features) ·
[Add it to your game site](#-add-it-to-your-game-site) ·
[Source](https://github.com/gamemakeristoohard/IndexedDB-File-Manager) ·
[FAQ](#-faq)

<img src="screenshot.png" alt="The file explorer showing a game's save folder" width="820">

</div>

---

## 🎮 Why?

Browser games and web ports keep saves, settings, mods and game data in
IndexedDB, where players can't reach them. That means:

- 😱 Clearing browser data wipes every save, with no backup.
- 🔒 Saves are stuck in one browser on one device.
- 🧩 Ports that need the player's own game files have no easy way to take them.
- 🐛 One corrupted save can break a game, with no way to delete it.

**IndexedDB File Explorer fixes all of that** with a desktop-style file explorer
you host next to your games: one folder to copy, one link to add.

## ✨ Features

### 🗂️ A real file explorer

- **Upload** files or whole folders, with buttons or drag and drop from the desktop
- **Download** a file, or any folder or selection as a **ZIP**, including ZIPs
  of many gigabytes
- **Big ZIPs go straight to disk** in Chrome and Edge: pick where to save and
  the ZIP is written as it's built, so it never has to fit in memory
- **ZIPs are built in the background**, so the page stays responsive while a
  large folder is zipped
- **New folder, rename, delete.** Folders are deleted with everything inside them.
- **Cut, copy and paste**, or **drag items onto a folder** to move them
- **Preview** images, audio, video and text, plus a hex view for anything else
- **Sort, filter and multi-select**, right-click menus and keyboard shortcuts
- Handles folders with thousands of files

### 🧭 Sees everything on your site

- Lists **every IndexedDB database** on your site and every store inside it
- **BrowserFS stores** open as files and folders
- **Any other store** opens as a key/value list, so you can back up, inspect and
  clean up data from games that don't use BrowserFS
- **Create** new databases and stores, with the database and store named
  however you like

### 🔗 Made to link to

- Open straight to a game's save folder from a link:
  `/files/?db=mygame&store=mygame&path=/saves`
- Every folder you browse updates the address bar, so any folder can be
  bookmarked
- Remembers the last game you managed

### 🛡️ Safe with player data

- **Fully compatible with BrowserFS.** Games read everything written here, and
  this tool reads everything games write.
- **All-or-nothing changes.** If something fails partway, such as running out of
  space, nothing is left half-written.
- **Asks before anything destructive**: deleting files, replacing files on
  upload, deleting a database.
- **Never blocks a game.** If a game needs its database while the file explorer
  is open, the file explorer steps aside.
- **One-click persistent storage** asks the browser not to clear saves when the
  disk fills up.

### 💅 Polished

- 🌗 Light and dark themes that follow the system setting
- 📱 Works on phones and tablets
- ⌨️ Full keyboard control
- 📦 Can be added to the home screen (web app manifest included)

### ✈️ Works offline

- After the first visit, a copy of the page is kept on the device, so it
  **opens almost instantly** and **works without a connection**. Saves live in
  the browser anyway, so players can back up and manage them anywhere.
- When you publish a new version, players get a **Reload** prompt the next time
  they open the page. There's no version number to bump.

### 🧭 Tells players what their browser can't do

- If the player's browser is missing something the page uses (such as listing
  databases or saving to disk), a notice says **what won't work and what to do
  instead**. It shows once, and a link in the sidebar brings it back.

## 🕹️ What players can do

| | |
| --- | --- |
| 💾 **Back up saves** | Download the saves folder as a ZIP before clearing browser data or trying something risky. |
| 🔁 **Move saves between devices** | Download on one browser, unzip, then drop the folder onto the file explorer in another. |
| 📥 **Supply game files** | Upload the ROM, asset pack or data files a port needs, right into the folder it reads from. |
| 🧩 **Install mods** | Drag mods into the game's mods folder. |
| 🛠️ **Fix problems themselves** | Delete a corrupted save, reset settings, or download a config file, edit it and upload it again. |

## 🚀 Add it to your game site

**1. Get the code** and copy it into a folder on the same site as your games,
for example `/files/`:

```sh
git clone https://github.com/gamemakeristoohard/IndexedDB-File-Manager.git files
```

These are the files the page needs:

```
index.html  filemanager.html  sw.js  manifest.json  icon.png  css/  js/
```

No build step, no dependencies, no server code. Any static host works,
including GitHub Pages.

**2. Link to it** from your game, pointing at the game's database:

```html
<a href="/files/?db=mygame&store=mygame&path=/saves">💾 Manage save files</a>
```

Use the name your game passes to BrowserFS as `storeName` for both `db` and
`store`. If the game doesn't set one, BrowserFS uses `browserfs`.

**3. That's it.** 🎉

> **💡 One file explorer for all your games.** Browsers share IndexedDB across a
> whole origin (scheme, host and port). On GitHub Pages, every project under
> `username.github.io` is one origin, so a single copy at
> `username.github.io/files/` manages the saves of every game you host there.
> Give each game its own database name and the sidebar lists one per game.

## ⌨️ Keyboard shortcuts

| Key | Action |
| --- | --- |
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>Home</kbd> <kbd>End</kbd> | Move the selection (hold <kbd>Shift</kbd> to extend) |
| <kbd>Enter</kbd> | Open a folder or preview a file |
| <kbd>Backspace</kbd> | Up one folder |
| <kbd>Alt</kbd>+<kbd>←</kbd> / <kbd>Alt</kbd>+<kbd>→</kbd> | Back / forward |
| <kbd>F2</kbd> | Rename |
| <kbd>Del</kbd> | Delete |
| <kbd>Ctrl</kbd>+<kbd>A</kbd> | Select all |
| <kbd>Ctrl</kbd>+<kbd>C</kbd> / <kbd>X</kbd> / <kbd>V</kbd> | Copy / cut / paste |
| <kbd>Esc</kbd> | Clear the selection or close a menu |
| <kbd>F5</kbd> | Refresh |

Hold <kbd>Ctrl</kbd> or <kbd>Alt</kbd> while dropping dragged items to copy
instead of move.

## ❓ FAQ

<details>
<summary><b>Can it see other websites' data?</b></summary>

No. Browsers keep each site's IndexedDB separate, so the file explorer only sees
the site it's hosted on. That's why it goes next to your games.
</details>

<details>
<summary><b>The game doesn't see my changes.</b></summary>

BrowserFS loads a game's files into memory when the game starts. Close or reload
the game after changing its files. Changing files while the game is running
also risks the game's next save overwriting your changes.
</details>

<details>
<summary><b>My game doesn't use BrowserFS. Is this still useful?</b></summary>

Yes. Its data shows up as a key/value store, where each entry can be previewed,
downloaded, backed up as a ZIP, replaced or deleted.
</details>

<details>
<summary><b>Which browsers does it work in?</b></summary>

It is built for current Chrome, Edge, Firefox and Safari. Everything works in
Chrome and Edge. Elsewhere, a few extras may be missing, and the page tells the
player which ones and what to do instead:

| Feature | Without it |
| --- | --- |
| Listing databases (Chrome 71+, Safari 14+, Firefox 126+) | Open a database by name with the form in the sidebar |
| Saving big ZIPs to disk (Chrome, Edge) | ZIPs are built in memory; very large ones may fail |
| Background ZIP building | The page may pause briefly while zipping |
| Offline use | The page loads from the network each time |
| Uploading folders | Upload the files inside them instead |
| Persistent storage | Back up important saves as ZIPs |

The page must be served over HTTP(S), not opened from disk.
</details>

<details>
<summary><b>Can I add a store to a database that already exists?</b></summary>

Yes, but it raises the database's version number, and BrowserFS only opens
version 1 databases. The page warns you first. For anything BrowserFS should
read, create a new database instead.
</details>

<details>
<summary><b>Are there limits on ZIP downloads?</b></summary>

ZIPs are stored without compression. They use ZIP64 when needed, so there is
no limit on the total size or number of files, but each single file must be
under 4 GB. Without save-to-disk support, the whole ZIP must fit in memory.
</details>

## 🧪 Tests

```sh
node tests/run.mjs
```

The end-to-end suite runs in headless Chromium (needs
[Playwright](https://playwright.dev)). The real BrowserFS writes a game sandbox,
the file explorer changes it, and BrowserFS has to read every change back. It
also covers large folders, ZIP contents, streaming ZIPs to disk, offline loading,
the missing-feature notice, key/value stores and databases created by the file
manager.

## 📁 Project layout

| Path | What it does |
| --- | --- |
| `index.html`, `css/filemanager.css` | The page and its styles |
| `js/app.js` | The interface |
| `js/bfs.js` | Reads and writes BrowserFS's file system format |
| `js/raw.js` | Key/value view for other stores |
| `js/idb.js` | IndexedDB helpers |
| `js/zip.js` | ZIP writer for downloads, with ZIP64 |
| `js/zip-worker.js` | Builds ZIPs in the background |
| `js/features.js` | Checks which browser features are available |
| `sw.js` | Keeps the page on the device for offline use |
| `tests/` | End-to-end tests |

## 🙏 Credits

- **Sappharad**, whose Sonic 3 A.I.R. web port shipped the original file manager

---

<div align="center">

**If this saved your saves, [give it a ⭐](https://github.com/gamemakeristoohard/IndexedDB-File-Manager)**

[Report a bug or request a feature](https://github.com/gamemakeristoohard/IndexedDB-File-Manager/issues)

</div>
