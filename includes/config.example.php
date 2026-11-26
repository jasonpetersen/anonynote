<?php
// Copy this file to config.php (gitignored) and fill in the real values.
// config.php must never be committed.

// Database
define('DB_HOST', 'localhost');
define('DB_USER', '');
define('DB_PASS', '');
define('DB_NAME', '');

// Notepad hash IDs: changing either value changes every notepad URL.
define('HASH_NP_SALT', '');
define('HASH_NP_ALPHABET', '');

// Google Tag Manager container ID (e.g. GTM-XXXXXXX); empty disables GTM.
define('GTM_ID', '');

// Directory holding Composer packages (vendor/) and oauth-credentials.php, outside the web root.
define('PACKAGES_DIR', '');
