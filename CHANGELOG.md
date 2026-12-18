# Changelog

Anonynote's release history, newest first. Versions from 5.0.15 onward are in this repository's commit history, and 6.0.0 onward are tagged `vX.Y.Z`. Earlier versions come from archived copies of the site.

## Version 7
The server side was rewritten for a move from traditional hosting to Cloudflare: PHP was replaced with JavaScript running on Cloudflare Workers, and MySQL with SQLite (Cloudflare D1). Syncing between device and server was rebuilt so that no change is lost.

### 7.2.2 (2026-12-18)
- The line above the Recent notepads button in the installed app reads "Or select a recently opened notepad" again, in every language. Since 7.2.0 it repeated the button's own text: the two shared an id, so the button's text was written over the line above it.
- The Online/Offline switch keeps its size on the narrowest phones (below 360px), where it and its text used to shrink.
- Online/Offline text too long for one line wraps onto a second instead of being cut off at the end of the first. Among today's languages only Greek needs it, at 320px; it leaves room for longer translations.

### 7.2.1 (2026-12-17)
- Opening a notepad puts the keyboard focus on the notepad itself, and at launch the app holds it there until you first click, tap or type. Something outside the app (seen in one Chrome profile, on one notepad) was placing the text cursor in the notepad description at launch; the app now decides where focus goes instead of leaving it to chance.

### 7.2.0 (2026-12-17)
- **New address: anonynote.app.** Every notepad is at the same path on the new domain, and links to anonynote.org keep working.
- Browser visitors to anonynote.org are taken to the same page on anonynote.app. Unsent edits are delivered first, and the list of notepads opened on the device and the settings come along. Nothing is deleted on the old domain. Anyone offline, in Offline Mode or with edits that can't be sent yet stays where they are until a later visit.
- Apps installed from anonynote.org keep working, syncing and updating there; an installed app can't change its domain.
- Installing the app: browsers that support it (Chrome on Android and desktop) can show a fuller install window, with a description and screenshots. The manifest now states the app's identity (`id`) explicitly, with the value browsers already assumed, so existing installs are unaffected.
- Buttons throughout the site use the app's own typeface, Atkinson Hyperlegible; some, like the recent notepads list, were still in Arial. The splash screen's Reload button stays in Arial on purpose: the splash screen must not depend on anything that has to load.
- The plus and minus signs on the Recent notepads button are vertically centered, and in line with the ✕ buttons below them. They were emoji characters, so their position depended on each device's font.
- **Opens instantly from the device.** The app no longer waits for the server before opening. A notepad already on the device appears at once, and the server's copy is fetched behind it; if anything changed, the notepad updates in place, keeping its scroll position and expanded notes, and never while you're typing, renaming, dragging or have a menu or dialog open. On a connection that's there but barely working, this used to keep the loading screen up for up to 5 seconds. Notepads not yet on the device, and browser tabs on anonynote.org (which may be about to move), still wait for the server.
- When the connection comes back after being lost, the open notepad catches up on changes made elsewhere in the meantime.
- The loading screen takes the color of your theme (teal, dark teal, red or black), and so do the browser's address bar and the phone's status bar where the browser supports it (Chrome on Android, installed apps on computers, Safari on Mac). Both were always teal before. The theme is known before the first paint, so this costs no time.
- When loading gets stuck, the Reload button appears sooner where the cause is known: after 5 seconds if the stylesheets haven't arrived, and after 4 seconds if the device's storage doesn't answer (a reload fixes both). Otherwise it still appears after 7.5 seconds. The app is never shown unstyled. Each time the button appears, the app reports which loading step was stuck to the site's logs (no notepad content), so these stalls can be diagnosed. The error icon on the loading screen no longer depends on the icon font.
- **Icons are SVG.** The IcoMoon icon font (a 2010s technique) is replaced by an SVG icon set built into every page, so icons appear with the page itself: no separate font download, nothing to wait for, and they work offline from the first visit. Each icon is drawn centered in a standard 24×24 box (the switches keep their wide shape), so one rule places every icon, and the small per-icon position adjustments are gone. Icons look as before. The visible differences: the round + button now sits the same distance from the bottom of the screen as from the side (it was about 6 pixels lower), and a few icons, like copy and trash, are exactly centered in their circles. The header's gear and menu buttons are now centered in the header by their position, rather than by a nudge inside the icon font.
- **A simpler Online/Offline button.** The word now sits beside a small switch, the same one used in Settings, instead of being squeezed inside a large switch shape. The switch is as tall as the menu icon and the word is 18 pixels (16 on the smallest phones, under 360 pixels wide). It's one size in every language, where Greek, Spanish, Hindi and Japanese each needed their own smaller size and long words wrapped onto two lines. The switch is on (filled) when online.
- Icons in round buttons (the ⋯ options button, the up and down arrows, the note tools), on the add-note button, in the notepad's header row (palette and check-all) and in every note's checkbox are exactly centered; they sat 1 to 2 pixels off.
- The header lines up with the page: its left and right edges match the content's (10 pixels on phones, 20 on larger screens), where it used 24 and 20. The gear is now part of the header.
- High Contrast: the floating buttons (refresh, sort, expand, top) turn gray on hover, like the theme's other white buttons; they had no hover change.
- Widening the window to desktop size no longer re-downloads the notepad from the server (with the page locked and the sync indicator running) just to add the row tool buttons; they're built from the notes already on the device, the moment the window crosses 768 pixels.
- The notepad description's box fits its text again after the window is resized. Its height was measured once, so crossing 480 pixels (where the text size changes) left a gap below the text, or cut a line off.
- The Desert Sunset theme is now called Desert, in every language.
- The sync indicator is the same size as the gear and menu icons; it was the biggest thing in the header. The spinner only appears when a save takes longer than half a second, so quick saves go straight to the check instead of flashing a half-grown spinner. The check stays 1.5 seconds instead of 3, and a warning stays until the next successful save instead of disappearing after 3 seconds.
- Internal: icon class names follow one house standard, `icon icon-<name>`, with clearer names than Font Awesome's (`close`, `menu`, `settings`, `dots-h`). Everything icon-like comes from the set: the Recent notepads plus and minus, the color swatch's tick and the carets on a long note's More and Less, which used the device's own font. There's one helper, `icon('name')`, in main.js. The sprite is src/pages/html/icons.svg.
- **The loading screen leaves with an eraser.** Instead of vanishing in a blink, the blue is rubbed out in streaky back-and-forth sweeps over a second, and the app can be used from the moment it starts. With Reduce Motion turned on in the system settings, it fades quickly instead. The loading spinner only appears if loading takes longer than half a second, and once shown it stays at least half a second, so it never flashes.
- The loading screen appears at once, even on a first visit or a slow connection. The stylesheets and Google Fonts load without holding up the first paint again, as they did before 6.0.0, and the app still waits for them behind the loading screen. If the font is slow, the app opens after 3 seconds in a fallback font and switches when it arrives. Other pages load the font the same way.
- Search engines and link previews are pointed to anonynote.app (canonical links, sitemap).
- Internal: the handover data stays in the part of the address that browsers never send to a server, is removed before any other script runs, and is accepted only from anonynote.org. The move can be switched off on the server at once (`MOVE` in `wrangler.jsonc`).

### 7.1.4 (2026-12-15)
- Contact form: a Cloudflare Turnstile check above the Send button. Most visitors pass without clicking; nothing is sent unless Cloudflare confirms the check on the server. Added after an automated browser on a weekly schedule kept submitting test messages that the hidden honeypot field couldn't catch, because it loads the page like a person.
- Contact form: addresses at domains reserved for documentation and testing (`example.com`, `.org`, `.net`, and `.test`, `.invalid`, `.example`, `.localhost`) are rejected as invalid; look-alikes such as `example-shop.com` still work.
- Contact form: if verification fails or expires, the page asks the visitor to complete it and press Send again, and resets the check after every attempt that didn't send.
- Internal: rejected contact submissions are logged as `contact_rejected` with only a reason (honeypot, invalid, invalid_email, reserved_email, turnstile_missing, turnstile), never the visitor's details. New secret `TURNSTILE_SECRET_KEY`; the public site key is in `wrangler.jsonc`. Local development uses Cloudflare's published test keys.
- Internal: `.dev.vars.example` notes that values are read literally (a JSON-escaped `\/` breaks the Gmail token). Worker tests cover the new contact checks without sending mail.

### 7.1.3 (2026-12-04)
- High Contrast: the edit page's note box has a solid white border as its outermost edge, with no note color showing outside it.

### 7.1.2 (2026-12-04)
- Fixed: on iPhone, with a long note expanded, scrolling to the bottom of a notepad hit an invisible wall that bounced. The app was re-measuring note lengths every frame (a feedback loop), and each measurement briefly folded expanded notes, which iOS answers by pulling the scroll position up. Measuring now runs only when notes change or the notepad's width changes, and never changes the page's layout.
- Expanded notes stay expanded after saving on the edit page and after Refresh (going Home and back still opens the notepad fresh, all folded).
- The Expand all / Collapse all button is correctly greyed out on a notepad with no notes and after Delete all.
- Selecting notes with the mouse to copy them picks up only the note text: no More/Less link, and no lines of spaces from the row's buttons.
- High Contrast: the Settings dropdowns have a white border on iPhone too (iOS Safari doesn't draw the inner shadow used elsewhere).

### 7.1.1 (2026-12-03)
- Fixed: on phones, a long note's More/Less link stayed visible (and tappable) while the note's ⋯ menu was open; it now hides with the note text.

### 7.1.0 (2026-12-03)
- **High Contrast theme.** A fourth theme, built to WCAG AAA: text at 7:1 or more (most well above), visible edges on every control, solid colors, yellow underlined links, no fades or stripes behind text. Checked notes show their state with the checkbox alone.
- **Long notes fold.** On every screen size, a note longer than 5 lines shows its first 5 with a "More" link to open it and "Less" to fold it again (it used to cut by character count, on phones only, with no way to fold back). A new Expand all / Collapse all button in the notepad's buttons and the floating ⋮ group opens or folds every long note while keeping the note at the top of the screen in place.
- **Check notes from the edit page.** A Check box beside the color picker; the change applies on Save, like color. On phones the two stack, buttons on the left.
- **Confirm before deleting a note** from the trash button on a notepad's rows. The phone layout's ⋯ menu still deletes at once (it is already a second tap), as does Delete on the edit page.
- **Recent notepads:** each entry can be removed from the device with its own ✕ (sending any unsynced changes first, and saying what would be lost when it can't); a Settings switch (Home → Show recent notepads) turns the list off; opening and closing the list no longer fails on iPhone, where one tap was toggling it twice.
- Settings: clearer wording for clearing this device's data ("Clear Local Data").
- The notepad's buttons fit six: one row on wide screens, two rows of three on tablets, icons only on phones. The new button's color is placed in the widest gap between the others' hues, per theme.
- New Expand and Collapse icons in the app's icon font. The `.woff` fallback font, which had drifted from the `.woff2`, is rebuilt from it.
- The loading overlay (renamed from "user lock") now covers the settings gear and menu button while the app waits on the server. Page layers follow one named z-index scale.
- Fixed: going Back to a notepad that had been removed from the device no longer breaks the app.
- Long-pressing a note to copy it cleans up if the system cancels the touch, and no longer delays scrolling on iPhone.
- The notepad description's left and right padding matches the notepad name.

### 7.0.9 (2026-11-28)
- After losing its connection, the app keeps checking until it is back (it used to give up after a few minutes), and checks at once when it returns to the foreground.
- Added SETUP.md: how to build the site on Cloudflare from scratch.

### 7.0.8 (2026-11-28)
- Server logs, and anonymous reports of errors in visitors' browsers.
- The connection check also tests the database, so a database outage puts the app in Offline Mode instead of failing.
- Renamed the sync endpoint files to say what they do.

### 7.0.7 (2026-11-27)
- Restored the IcoMoon credit on the Credits page.

### 7.0.6 (2026-11-27)
- Removed the PHP site now that Cloudflare serves anonynote.org.
- Updated the Credits page for the Cloudflare stack.

### 7.0.5 (2026-11-27)
- Notes that share a position are always listed in the same order. Notes are indexed by notepad and position.

### 7.0.4 (2026-11-27)
- Fixed the tool button animations on iOS (the same WebKit painting bug as 7.0.3).

### 7.0.3 (2026-11-27)
- Fixed the delete animation on iOS: notes shrink to nothing again, with a workaround for a WebKit painting bug.

### 7.0.2 (2026-11-27)
- The app returns to the home screen, instead of a blank one, when a notepad no longer exists on the server.

### 7.0.0 (2026-11-27)
- **New platform.** The pages, API, service worker and redirects are served by a Cloudflare Worker, the static files by Cloudflare, and the data is stored in a D1 (SQLite) database, imported from MySQL. All 16 data endpoints were ported, and the ones that check and then write now do both in one atomic step.
- **Sync v2.** Rebuilt how changes get from the device to the server. Every change waits in an outbox on the device until the server confirms it with a receipt, so nothing is lost to a dropped connection, a closed tab or a crash. Changes from two devices are merged field by field. The app asks the browser to keep its storage while changes are unsent.
- If a notepad's name is already taken when it reaches the server, it is given a numbered name. One dialog lists any renamed notepads, and an open notepad updates to its new name and address.
- The contact form sends through the Gmail API.
- A staging environment, and every request fits within the free plan's 10 ms CPU limit.

## Version 6
The entire app was extensively overhauled, dropping jQuery in favor of vanilla JavaScript. Several other libraries were dropped, replaced by custom code or features built into the browser. Anonynote gained support for multiple languages and themes. This is the first version of Anonynote to use AI assistance in writing code.

### 6.2.0 (2026-11-27)
- Removed the notepad lock and unlock feature.

### 6.1.1 (2026-11-27)
- The app offers to reload when a new version takes over.

### 6.1.0 (2026-11-26)
- All animation now uses the browser's built-in Web Animations API, replacing the Anime.js library and CSS transitions. This fixed animations that misbehaved on iOS Safari.

### 6.0.23 (2026-11-26)
- The modal window animates with the Web Animations API.
- Private network (LAN) addresses are exempt from the HTTPS redirect, for testing on phones.

### 6.0.22 (2026-11-26)
- A missing or malformed notepad hash returns a clear error instead of a server error.

### 6.0.21 (2026-11-26)
- Moved real configuration values into a gitignored file.
- Language and notepad parameters in requests are read safely.
- Small PHP clean-ups.

### 6.0.20 (2026-11-26)
- Fixed an SQL injection flaw in note reordering and turned off stacked queries.
- Notepad names are escaped before they are displayed.
- Added security headers.
- Stopped accepting plaintext lock passwords.
- The contact form sends mail over port 587 with STARTTLS.
- Updated the third-party libraries: Hashids 1.0.5 to 5.0.2, SortableJS 1.15.7, Anime.js 4.5.0, idb 8.0.4, linkifyjs 4.4.0, Workbox 7.4.1.

### 6.0.19 (2026-04-11)
- The version number is kept in one place.
- API responses declare UTF-8.

### 6.0.17 (2026-04-05)
- Six new languages: Chinese (Simplified), Greek, Hindi, Japanese, Portuguese (Brazil) and Spanish (Mexico).
- Expanded About page with illustrated guides: adding a note, the tool buttons, settings, the JSON API, and adding Anonynote to the home screen on Android and iOS.

### 6.0.16 (2026-04-04)
- The color picker stays on screen near the right edge.
- Fixed long-press timing on touch devices.

### 6.0.14 (2026-03-19)
- Fixed the modal's scroll position and the footer's placement.
- Redirects keep query strings, and localhost is exempt from the HTTPS redirect.

### 6.0.0 (2026-03-18)
- Extensive overhaul of the whole site. jQuery and jQuery UI were removed and the code rewritten in plain JavaScript.
- Many third-party libraries were removed or replaced: the Spectrum color picker gave way to a built-in nine-color palette, SortableJS handles drag-to-reorder, linkify was updated to version 4, the Quform contact form was replaced by the site's own, and the browser's `Intl.Segmenter` counts characters, so emoji count correctly.
- Themes: Light, Dark and Desert Sunset.
- Proper support for multiple languages, chosen in Settings. Italian was the first translation.
- A new Settings panel (appearance, language, app version, local data) replaces the toolbar and the Advanced panel.
- The JSON link became the "JSON API".
- A prompt to add Anonynote to the home screen.
- A new About page, and new icons and favicons.
- The service worker is now built with Workbox.

## Version 5
Anonynote became a Progressive Web App, with IndexedDB running parallel to MySQL.

### 5.2.8 (2023-04-20)
- Copy a note to the clipboard on phones and touch devices, using the modern Clipboard API (replacing clipboard.js).

### 5.2.7 (2023-04-17)
- Bug fixes. "Purge IndexedDB" is now "Purge Local Database".

### 5.2.6 (2023-04-15)
- A notepad's name and description are refreshed from the server when it opens, so the recent notepads list stays current.

### 5.2.5 (2021-11-23)
- Fixed the sticky buttons.
- The sync dialog explains that the local database is cleared after syncing.

### 5.2.4 (2021-09-05)
- Updated the color picker and fixed its bugs. Added explanatory text to "Change all colors".

### 5.2.3 (2021-09-03)
- Further tuned the internet re-check.

### 5.2.2 (2021-08-27)
- Refined the internet re-check.

### 5.2.1 (2021-08-19)
- Wording fixes: the sync dialog now says you are back online, and the dark mode notice says the app (not the page) will reload. Style fixes.

### 5.2.0 (2021-08-10)
- A list of recently opened notepads on the home screen.
- Dark mode, following the device's setting, with a manual override.
- The Offline Mode switch moved to the header, and a Status panel was added.
- Switched to Google Tag Manager. Design refresh.

### 5.1.2 (2021-03-28)
- Quick add fixes.

### 5.1.1 (2021-03-28)
- After losing its connection, the app re-checks automatically (three tries, 45 seconds apart). Connection checks and other requests have separate timeouts.
- Style updates.

### 5.0.16 (2021-03-26)
- Connection checks ask the server, instead of trusting the browser's online status.
- Small fixes from 2020: margins and borders, protocol detection, JSON headers.

### 5.0.15 (2019-09-06)
- **Anonynote became a Progressive Web App:** installable on phones, tablets and computers, and usable offline through a service worker.
- Notepads are kept on the device in IndexedDB. Changes made offline are synced when the connection returns, with a dialog that reports any problems one notepad at a time (name taken, notepad locked or deleted).
- Offline Mode turns on by itself when the connection drops and off when it returns. It can still be switched by hand.
- A toolbar showing internet and local database status, and an Advanced panel with app versions and a button to clear local data.
- A JSON button for using a notepad in webhooks, Go to top, and a toggle for the tool buttons.
- Translations moved to JSON locale files. The German and Chinese versions and social sharing were removed.
- jQuery 1.12 was updated to 3.4.1, and most of the front end was rewritten.
- December 2019 (no version change): updated redirect rules and Google Analytics code.

## Version 4
Major features were added, including a first iteration of offline functionality and checking and unchecking notes.

### 4.0 (2018-12-26)
- Checkboxes on notes: check one, check all, and sort by checked or unchecked.
- Offline Mode: keep working when the connection drops.
- New notes appear immediately, with animation by Anime.js.
- Large front-end rewrite, and every server endpoint revised.

## Version 3
Major features were added, including quick add, notepad lock, a JSON view of each notepad, and copy to clipboard.

### 3.2 (2018-10-09)
- Moved from anonynote.net to **anonynote.org**, and all traffic is redirected to HTTPS.
- A read-only JSON view of each notepad at `/<notepad>/json`.
- Smoother scrolling, and better detection of touch devices.

### 3.1 (2018-02-01)
- Lock a notepad with a password: a locked notepad can be read but not edited, and unlocks itself after 30 days.
- Chinese translation, alongside English and German.
- Copy a note to the clipboard.
- A message and bookmarking tip in an empty notepad, and clearer connection errors.

### 3.0 (2017-04-22)
- Quick add for short notes, notepad descriptions, change all colors, delete all notes, and sort (A to Z, Z to A, by color).
- Share a notepad on social networks, and a refresh button.
- Dialog windows replaced the status messages.
- A contact form, in English and German.
- Notepad addresses switched to Hashids, and the server endpoints moved to `/ajax/`.

## Version 2
Anonynote spun off from its original sandbox location within peterscene.com to its own domain.

### 2.1 (2017-03-21)
- Each notepad has its own short address (`anonynote.net/<id>`), so it can be bookmarked or linked to.
- Visual refresh and new icons. German 404 page.

### 2.0 (2016-08-05)
- Anonynote on its own domain, anonynote.net. No accounts or passwords: a notepad's name, up to 16 characters, is its key.
- Add, edit and delete notes. Color each note, reorder notes by dragging or with move up and down, and rename a notepad. Web addresses in notes become links.
- English and German, with About, Credits and Contact pages.
