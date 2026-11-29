# Changelog

The main milestones in Anonynote's history. This is a broad overview, not a list of every release: the commit
history and the `vX.Y.Z` tags have the details.

## 7.0 (November 2026): Cloudflare

The site moved from PHP and MySQL on shared hosting to Cloudflare Workers and D1. See [SETUP.md](SETUP.md).

- **New platform.** The pages, API, service worker and redirects are served by a Cloudflare Worker, the static files
  by Cloudflare, and the data is stored in a D1 (SQLite) database. The PHP site was retired.
- **Sync v2.** Rebuilt how changes get from the device to the server. Every change waits in an outbox on the device
  until the server confirms it, so nothing is lost to a dropped connection, a closed tab or a crash. Changes from two
  devices are merged field by field. If a notepad's name is already taken when it reaches the server, it is given a
  numbered name and the app says so.
- **Contact form** sends through the Gmail API.
- **Fixes:** the delete and tool animations on iOS (a WebKit painting bug), the order of notes that share a position,
  and a blank screen when a notepad no longer exists on the server.
- **7.0.8:** server logs, anonymous reports of errors in visitors' browsers, and a connection check that also tests
  the database, so a database outage puts the app in Offline Mode instead of failing.
- **7.0.9:** after losing its connection, the app keeps checking until it is back (it used to give up after a few
  minutes), and checks at once when it returns to the foreground.

## 6.2 (November 2026)

- Removed the notepad lock and unlock feature.

## 6.1 (November 2026)

- All animation now uses the browser's built-in Web Animations API, replacing the Anime.js library and CSS
  transitions. This fixed animations that misbehaved on iOS Safari.
- The app offers to reload when a new version takes over.

## 6.0.20 to 6.0.23 (November 2026): security and maintenance

- Fixed an SQL injection flaw in note reordering, escaped notepad names before display, and added security headers.
- Stopped accepting plaintext lock passwords.
- Moved real configuration values into a gitignored file.
- Updated the third-party libraries (Hashids, SortableJS, idb, linkifyjs, Workbox).

## 6.0 (March 2026): the rewrite

- Extensive overhaul of the whole site. jQuery was removed and the code rewritten in plain JavaScript. Many
  third-party libraries were removed or updated.
- Proper support for multiple languages and themes. New translations followed in 6.0.17.
- A new About page.

## 5.x (2019 to 2025): Progressive Web App

- **5.0 (2019):** Anonynote became a Progressive Web App: installable on phones, tablets and computers, and usable
  offline.
- **5.2 (August 2021):** a list of recently opened notepads (in the installed app) and dark mode.
- **2021:** switched to Google Tag Manager; improved how the app re-checks a poor connection.
- **2023:** copying a note to the clipboard on phones and touch devices, using the modern Clipboard API.

## Before 2019

Anonynote began in 2014 on the first version of [peterscene.com](https://peterscene.com) and later moved to its own
website, with design and feature updates along the way. That history predates this repository.
