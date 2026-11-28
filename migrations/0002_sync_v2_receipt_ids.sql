-- Sync v2: client receipt IDs. The browser gives every note and notepad it creates a random ID (crypto.randomUUID())
-- so the server can recognise a repeated request (a retry after a timeout) instead of creating a duplicate.
-- The sequential integer IDs stay the primary keys; existing rows and old front ends simply have no cid (NULL).
-- SQLite treats NULLs as distinct, so the unique indexes only constrain rows that have a cid.
ALTER TABLE notes ADD COLUMN cid TEXT DEFAULT NULL;
ALTER TABLE notepads ADD COLUMN cid TEXT DEFAULT NULL;
CREATE UNIQUE INDEX idx_notes_cid ON notes (cid);
CREATE UNIQUE INDEX idx_notepads_cid ON notepads (cid);
-- Notepad names are the access key and must be unique. Until now only application checks enforced that (and a race
-- could slip through); this makes it a hard rule. Same BINARY collation, so names stay case-sensitive.
-- If an import ever contains duplicate names, this statement fails, which is the alarm we want.
DROP INDEX idx_notepads_npname;
CREATE UNIQUE INDEX idx_notepads_npname ON notepads (npname);
