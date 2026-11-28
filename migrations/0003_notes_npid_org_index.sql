-- One index on (npid, org) instead of (npid) alone. "Add a note on top" needs MAX(org) for its notepad, which with the
-- old index meant reading every note in the notepad (157 rows for a 157-note notepad); with this index it is a single
-- lookup. Loading a notepad (ORDER BY org DESC) also reads notes straight from the index in order, and every query that
-- filters on npid alone still uses it. Created before the old one is dropped, so there is never a moment without one.
CREATE INDEX idx_notes_npid_org ON notes (npid, org);
DROP INDEX idx_notes_npid;
