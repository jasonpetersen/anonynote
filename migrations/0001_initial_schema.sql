-- Anonynote D1 schema, ported from the MySQL tables `notepads` and `notes` (utf8mb4_bin).
-- Changes from MySQL:
--   * lockdate/lockpass dropped (lock feature removed in 6.2.0).
--   * AUTOINCREMENT keeps MySQL's never-reuse-an-ID behaviour; the importer seeds sqlite_sequence
--     from MySQL's AUTO_INCREMENT counters.
--   * Indexes on notes.npid and notepads.npname, which MySQL lacked, so lookups don't scan whole tables
--     (D1 bills rows read). They change speed only, not results.
-- SQLite's default BINARY collation matches utf8mb4_bin, so name comparisons stay case-sensitive.
-- Dates are TEXT in 'YYYY-MM-DD HH:MM:SS', UTC (production PHP already stores UTC).

CREATE TABLE notepads (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	npname TEXT NOT NULL,
	npdesc TEXT DEFAULT NULL,
	lastedit TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE notes (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	npid INTEGER NOT NULL,
	org INTEGER NOT NULL,
	color INTEGER NOT NULL DEFAULT 0,
	checked INTEGER NOT NULL DEFAULT 0,
	text TEXT NOT NULL,
	lastedit TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_notepads_npname ON notepads (npname);
CREATE INDEX idx_notes_npid ON notes (npid);
