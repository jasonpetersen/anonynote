<?php
/*
	Hashids 5.0.2 (https://github.com/vinkla/hashids), MIT license: see includes/Hashids/LICENSE.
	Output is identical to the Hashids 1.0.5 this file previously contained, so existing notepad
	URLs keep working. Requires PHP 8.1+, mbstring, and either the bcmath or gmp extension.
*/

require_once __DIR__ . '/Hashids/Math/MathInterface.php';
require_once __DIR__ . '/Hashids/Math/BCMath.php';
require_once __DIR__ . '/Hashids/Math/Gmp.php';
require_once __DIR__ . '/Hashids/HashidsInterface.php';
require_once __DIR__ . '/Hashids/Hashids.php';

/**
 * The app's notepad hasher (notepad id <-> public hash). One shared, lazily built instance.
 * Requires includes/global.php to be loaded first (HASH_NP_* constants).
 */
function npHasher(): \Hashids\Hashids {
	static $hasher = null;
	return $hasher ??= new \Hashids\Hashids(HASH_NP_SALT, HASH_NP_CHAR, HASH_NP_ALPHABET);
}
