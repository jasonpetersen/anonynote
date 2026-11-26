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

// Temporary: lets existing `new Hashids(...)` call sites resolve to the namespaced class.
class_alias(\Hashids\Hashids::class, 'Hashids');
