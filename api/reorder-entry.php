<?php
if (!isset($_SERVER['HTTP_X_REQUESTED_WITH']) || $_SERVER['HTTP_X_REQUESTED_WITH'] !== 'XMLHttpRequest') {
	include realpath($_SERVER['DOCUMENT_ROOT']) . '/404.php';
	exit;
}

header('Content-Type: application/json; charset=utf-8');

require realpath($_SERVER['DOCUMENT_ROOT']) . '/includes/global.php';
require realpath($_SERVER['DOCUMENT_ROOT']) . '/includes/database-class.php';
require realpath($_SERVER['DOCUMENT_ROOT']) . '/includes/hashids.php';

$npHashMethod = npHasher();

$unixTimestamp = time();
$timestamp = date('Y-m-d H:i:s', $unixTimestamp);

$rawData = file_get_contents("php://input");
$jsonData = json_decode($rawData, true);

$nphash = $jsonData['nphash'];
$npDecodeArray = $npHashMethod->decode($nphash);

$postData = array();

if (count($npDecodeArray) == 0) {
	$postData["result"] = "hashfail";
	goto bail;
} else {
	$npid = implode($npDecodeArray);
	$database = new Database();
	$database->query('SELECT * FROM notepads WHERE id = :npid');
	$database->bind(':npid', $npid);
	$row = $database->single();
	if ($database->rowCount() != 0) {
		if (!is_null($row["lockdate"])) {
			$dateLock = DateTime::createFromFormat('Y-m-d H:i:s', $row["lockdate"]);
			$dateNow = new DateTime("now");
			if ($dateLock > $dateNow) {
				$postData["result"] = "lockfail";
				goto bail;
			}
		}
	}
	// Every entry must be a positive integer note ID; never interpolate client input into SQL.
	$orderArray = $jsonData['noteorder'] ?? null;
	if (!is_array($orderArray) || count($orderArray) == 0) {
		$postData["result"] = "matchfail";
		goto bail;
	}
	$orderIds = array();
	foreach (array_values($orderArray) as $v) {
		$id = filter_var($v, FILTER_VALIDATE_INT, array('options' => array('min_range' => 1)));
		if ($id === false) {
			$postData["result"] = "matchfail";
			goto bail;
		}
		$orderIds[] = $id;
	}
	if (count(array_unique($orderIds)) != count($orderIds)) {
		$postData["result"] = "matchfail";
		goto bail;
	}
	// All of the IDs must exist and belong to this notepad.
	$placeholders = array();
	foreach ($orderIds as $i => $id) $placeholders[] = ':id' . $i;
	$database->query('SELECT COUNT(*) AS n FROM notes WHERE npid = :npid AND id IN (' . implode(', ', $placeholders) . ')');
	$database->bind(':npid', (int)$npid);
	foreach ($orderIds as $i => $id) $database->bind(':id' . $i, $id);
	$match = $database->single();
	if ((int)$match["n"] != count($orderIds)) {
		$postData["result"] = "matchfail";
		goto bail;
	}
	$orderArray = $orderIds;
	$database->beginTransaction();
	$database->query('UPDATE notes SET org = :org, lastedit = :lastedit WHERE id = :id');
	foreach ($orderArray as $k => $v) {
		$o = count($orderArray) - $k;
		$database->bind(':org', $o);
		$database->bind(':lastedit', $timestamp);
		$database->bind(':id', $v);
		$database->execute();
		$postData[$o] = $v;
	}
	$database->endTransaction();
	$postData = array(
		'result' => "success",
		'lastEdit' => $unixTimestamp
	);
	goto bail;
}

bail:
echo json_encode($postData);
exit;
?>
