# Discord add-ons for Bettercord

Plain `.js` files for [Bettercord](https://github.com/Kevz-ozz/Bettercord-Patches)'s **Custom & local add-ons** feature.
They are not Morphe patches and aren't part of this repository's patch bundle.

| File | What it does |
|---|---|
| `swipe-between-posts.js` | In the full-screen media viewer, swiping past the first or last item of a post continues into the previous or next post with media. |
| `download-location.js` | Adds **Download location** to Bettercord Hub's **System** section: ask every time, or always save to one folder you pick. |

## Install

1. Patch Discord with Bettercord, including "Custom & local add-ons", and turn that feature on.
2. Open its **Custom add-ons** page and import the `.js` file.
3. Wait about five seconds after Discord starts: add-ons hook in after start-up.

Supports Discord 355.10 (Bettercord 0.0.11), 357.17 (0.0.13) and 359.20 (0.0.14 beta). Module numbers change with every
Discord version, so other versions need new numbers in each file's `WANTED` table; the add-on shows a message if so.

## Good to know

**Swipe between posts**
- Works when media is opened from a chat. Search results and avatars keep Discord's own behaviour.
- When you near the end of the loaded messages, it requests more channel history from Discord, 50 messages at a time,
  and stops after 4 pages in a row without media.
- Blocked and ignored people's posts and embedded web players (YouTube, TikTok) from other posts are skipped.
- On 357.17, older posts beyond the loaded messages aren't added.
- The picture may flicker briefly when older posts are added in front of it.

**Download location**
- **Ask every time** opens Android's "Save as" screen. **Specified location** saves to one folder without asking.
- Android limits which folders an app can save to. When you pick one, the add-on writes two small test files there,
  removes them, and only accepts the folder if that worked. Use a folder inside Download, Documents, Pictures or DCIM: Android
  doesn't let apps save by path to folders you made at the top of the storage;
  Android doesn't let you pick Download itself, but a folder inside it is fine.
- Files over 64 MB, and any failure, fall back to Discord's normal download.
- Bettercord's voice message download doesn't go through this.
