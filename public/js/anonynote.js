//** CONSTANTS & CONFIGURATION **//

let _appReady; const _appReadyPromise = new Promise(function(resolve) { _appReady = resolve; });// hold document ready
let holdReleaseCurrent = 0;// number; 0 to start, then increment upward until we hit holdReleaseTarget
const holdReleaseTarget = 6;// how many checks are needed before we release the hold on document ready. 1) Check internet connection, 2) Google Fonts loaded, 3) CSS loaded, 4) Locale loaded, 5) Core app variables set, 6) IndexedDB initialized
const launchSteps = ['connection', 'fonts', 'styles', 'language', 'launch-state', 'database'];// the same six, by name, for stall reports
let launchDone = new Set();// the steps that have released their hold
const launchStylesLimit = 5000;// milliseconds from page start; stylesheets still missing by then: offer the Reload button early
const launchDatabaseLimit = 4000;// milliseconds; IndexedDB still not answering after this long: offer the Reload button early

const speed = 400;// milliseconds; transition speed
const timeoutInternet = 5000;// milliseconds; how long to wait before bailing on an internet connection check
const timeoutPopup = 5000;// milliseconds; how long to wait before auto-dismissing the bottom screen popup
const timeoutApi = 7500;// milliseconds; how long to wait before bailing on an API call
const funcThrottle = 3000;// milliseconds; certain functions are throttled so as to not rapid-fire, but will trigger after no more than the provided number of milliseconds
const charSplitter = new Intl.Segmenter();// used for accurate character counting, correctly handling emojis and multi-byte characters
const desktopWidth = 768;// number; the pixel width at which desktop screen size begins
const noteColorCount = 9;// number; total colors in the color palette
const npnameMaxChar = 16;// number; notepad name character limit -- also defined in global.php
// escape text for safe insertion into HTML (element content or quoted attribute)
function escapeHtml(str) {
	return String(str ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#039;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
const npdescMaxChar = 160;// number; notepad description character limit, also defined in global.php
const noteLines = 5;// number; lines a long note shows before the rest folds away behind a "More" link (every screen size)
const notePrefix = "note-";// string; prefix for note ids

const isInWebApp = ((window.navigator.standalone == true) || (window.matchMedia('(display-mode: standalone)').matches)) ? true : false;// boolean; whether we're operating from within an iOS or Android web app environment
const clipboardAccess = (typeof navigator.clipboard === 'undefined') ? false : true;// boolean; whether there is access to the clipboard
const themeRegistry = [
	{ id: 0, key: 'light'         },
	{ id: 1, key: 'dark'          },
	{ id: 2, key: 'desert' },
	{ id: 3, key: 'high_contrast' }
];// ordered list of available themes; id matches data-theme attribute and localStorage value; key maps to locale.themes[key]

//** STATE VARIABLES **//

// variables stored in and retrieved from IndexedDB object stores
const idbDB = "anonynote";// the IDB database name
let idbVersion;// holds the current database version number
let notepadIdLocal;// number; if in notepad location, holds that notepad local ID
let offlineState = 0;// 0 = offline mode off (default); 1 = offline mode on; 2 = offline mode on by user choice; 3 = unavailable (no IDB support)
let localPadCounter = 0;// local notepad counter; default to 0, unless later pulled from an IndexedDB stored value
let localNoteCounter = 0;// unused since 7.0.0 (note local IDs are random, see newLocalId() in sync.js); kept in the snapshot for older data
let _storedLang = localStorage.getItem('_language');
let langCode = (_storedLang && (typeof availableLangs !== 'undefined') && (_storedLang in availableLangs)) ? _storedLang : 'en-US';// current language code
const _storedTheme = localStorage.getItem('_theme');
let currentTheme;
if (_storedTheme !== null && themeRegistry[parseInt(_storedTheme)] !== undefined) {
	currentTheme = parseInt(_storedTheme);
} else {
	currentTheme = (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 1 : 0;
	localStorage.setItem('_theme', String(currentTheme));
}// number; current theme ID — 0 = light (OS default), 1 = dark (OS default), 2+ = user selection only
let showRecent = localStorage.getItem('_recentNotepads') !== '0';// boolean; show the recent notepads list on the home page (installed app only); on unless turned off in Settings
let catalog = {};// object; holds information on every notepad opened on this device
let notepads = {};// object; holds all the notes for all the notepads opened on this device

// declare IndexedDB snapshot object store variables; temp variables to use or discard depending on conditions
let snapshotLoc, snapshotNotepadIdLocal, snapshotScroll;

let locale;// holds all the language for the app
let npScroll;// holds notepad scroll position for notepad <--> edit movement
let editDomId;// holds the domID of the note currently open in the edit screen
let modalScroll;// holds notepad scroll position when toggling the modal window
let modalForce = false;// boolean; set to true to prevent escaping and clicking to turn off the modal window
let touchStatus, touchTime, touchCoorStart, touchCoorMove, touchId;// variables that hold data on the most recent touch event
let statusComplete = 1;// boolean (1 or 0); 0 while an action is in progress
let statusTimer = 0;// the status indicator's pending spinner or hide
const STATUS_SPIN_DELAY = 500;// ms before the spinner shows: quick saves go straight to the check
const STATUS_CHECK_MS = 1500;// how long the check stays

let npLaunchFail;// boolean; set to true if there was a failed attempt to launch directly to a notepad page
let appLoc = "home";// holds the current application location (home, notepad, or edit); "home" by default
let appLaunched = false;// boolean; set to true when the application is finished prepping and actually running
let quickAddFocusOut = void 0;// holds a timer from the setTimeout() function
let _renameSaving = false;// boolean; guard to prevent concurrent rename save calls (focusout + Enter can both trigger save)
let notepadSortable = null;// holds the SortableJS instance for the notepad

let idbSupport;// boolean; holds whether there is IDB support
let deferredPrompt = null;// holds the beforeinstallprompt event for the PWA install prompt

let networkConn, internetConn;
networkConn = internetConn = (navigator.onLine) ? true : false;// boolean; whether network and internet connections are detected. assume their statuses are the same unless proven otherwise

const urlParams = {};// object; holds all URL parameters
window.location.href.replace(/[?&]+([^=&]+)=([^&]*)/gi, function(m, key, val) {
	urlParams[key] = val;
});

window.addEventListener('beforeinstallprompt', function(e) {
	e.preventDefault();
	deferredPrompt = e;
});
window.addEventListener('appinstalled', function() {
	deferredPrompt = null;
});

//** UTILITIES **//

// throttle: execute fn at most once per delay ms (trailing)
function throttle(fn, delay) {
	let timer;
	return function() {
		if (!timer) {
			let ctx = this, args = arguments;
			timer = setTimeout(function() { timer = null; fn.apply(ctx, args); }, delay);
		}
	};
}

// debounce: execute fn after delay ms of inactivity
function debounce(fn, delay) {
	let timer;
	return function() {
		let ctx = this, args = arguments;
		clearTimeout(timer);
		timer = setTimeout(function() { fn.apply(ctx, args); }, delay);
	};
}

function getUnixTimestamp() {
	let clientDate = new Date();
	let secondsUnix = Math.floor(clientDate.getTime()/1000);// number of seconds since Unix epoch
	return secondsUnix;
}

function getUnixTimestampMS() {
	let clientDate = new Date();
	let msUnix = clientDate.getTime();// number of milliseconds since Unix epoch
	return msUnix;
}

//** ERROR REPORTING **//

// Report the app's own uncaught errors (and sync failures the server caused) to /api/client-log, so problems on visitors'
// devices show up in the Worker's logs. Anonymous: the error message, where in the app's code it happened, the app version,
// the screen and the browser. Never note text, notepad names or the page address (it contains the notepad's hash). Errors
// from other origins (extensions, third-party scripts) are ignored. At most 10 reports per page load, no repeats.
let _reportedErrors = new Set();
function reportClientError(kind, message, source, line, column) {
	if (_reportedErrors.size >= 10) return;
	let key = `${kind}|${message}|${line}`;
	if (_reportedErrors.has(key)) return;
	_reportedErrors.add(key);
	try {
		fetch('/api/client-log', {
			method: 'POST',
			keepalive: true,
			headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/json' },
			body: JSON.stringify({
				kind: kind,
				message: String(message || '').slice(0, 300),
				source: String(source || '').replace(/[?#].*$/, '').replace(location.origin, '').slice(0, 200),
				line: Number(line) || 0,
				column: Number(column) || 0,
				version: (typeof appVer !== 'undefined') ? appVer : '',
				screen: appLoc,
				standalone: isInWebApp,
				ua: navigator.userAgent.slice(0, 200)
			})
		}).catch(function() {});
	} catch (e) {}
}
window.addEventListener('error', function(e) {
	if (!e.filename || e.filename.indexOf(location.origin) !== 0) return;// not our code
	reportClientError('error', e.message, e.filename, e.lineno, e.colno);
});
window.addEventListener('unhandledrejection', function(e) {
	let r = e.reason;
	let where = (r && r.stack) ? ((/https?:\/\/[^\s)]+/.exec(r.stack) || [''])[0]) : '';
	if (where && where.indexOf(location.origin) !== 0) return;// not our code
	reportClientError('unhandledrejection', (r && r.message) ? r.message : String(r), where, 0, 0);
});

//** NETWORK **//

function apiFetch(opts) {
	let method = (opts.type || "GET").toUpperCase();
	let url = opts.url;
	let dataType = opts.dataType || "json";
	let timeout = opts.timeout || timeoutApi;
	let controller = new AbortController();
	let timeoutId = setTimeout(function() { controller.abort(); }, timeout);
	let fetchOpts = { method: method, signal: controller.signal, headers: { "X-Requested-With": "XMLHttpRequest" } };
	if (method === "POST") {
		fetchOpts.headers["Content-Type"] = "application/json";
		if (opts.data) fetchOpts.body = (typeof opts.data === "string") ? opts.data : JSON.stringify(opts.data);
	} else if (opts.data && typeof opts.data === "object") {
		url += `?${new URLSearchParams(opts.data).toString()}`;
	}
	if (opts.beforeSend) opts.beforeSend();
	fetch(url, fetchOpts)
		.then(function(response) {
			clearTimeout(timeoutId);
			if (!response.ok) throw { status: response.status, type: "error" };
			return ((dataType === "text") ? response.text() : response.json()).then(function(data) { return [data, response]; });
		})
		.then(function([data, response]) {
			if (opts.success) opts.success(data, response);
			if (opts.complete) opts.complete();
		})
		.catch(function(err) {
			clearTimeout(timeoutId);
			// Re-throw JS runtime errors so they surface in the console as unhandled rejections.
			// Only plain network errors ({status, type}), AbortError, and TypeError (offline/CORS) belong here.
			if (err instanceof Error && err.name !== "AbortError" && !(err instanceof TypeError)) throw err;
			let isTimeout = (err && err.name === "AbortError");
			let status = isTimeout ? "timeout" : "error";
			let xhr = { status: isTimeout ? 0 : (err.status || 0) };
			if (opts.error) {
				opts.error(xhr, status, "");
			} else {
				userControl("open");
				statusIndicator("error");
				if (appLaunched == false) {
					if (appLoc == "notepad") {
						let _np = document.getElementById('notepad');
						_np.innerHTML = '';
						_np.removeAttribute('style');
						_np.classList.remove('active-loc');
						let _home = document.getElementById('home');
						_home.removeAttribute('style');
						_home.classList.add('active-loc');
						updateState("home", "replace");
						popupMsg(locale.popup.notepad_launch_timeout, "red");
					}
					document.getElementById('notepad-input').focus();
					splashHandler("clear");
				} else if (status == "timeout") {
					if (offlineState == 3) {
						errorModal("timeout");
					} else {
						internetConn = false;
						document.body.setAttribute('data-internet', 0);
						setOfflineState("system", 1);
						reconnectStart();
					}
				} else {
					errorModal(xhr.status);
				}
			}
			if (opts.complete) opts.complete();
		});
}

// Reconnecting after a lost connection. While the app has no internet connection it checks /api/is-connected with a
// growing gap (5, 10, 20, 40, then every 60 seconds) and never gives up. It pauses while the app is hidden (phones freeze
// background timers anyway) and checks at once when the app comes back to the foreground, regains focus, or the browser
// reports a network. It also runs when the user has Offline Mode on: the Offline Mode button stays disabled until the
// app knows the internet is back, and the user's choice is respected (setOfflineState won't override it).
const RECONNECT_DELAYS = [5, 10, 20, 40, 60];
let reconnectTimer = null, reconnectIdx = 0, reconnectBusy = false, reconnectLast = 0;
function reconnectWanted() {
	return !internetConn && offlineState != 3;
}
function reconnectStop() {
	clearTimeout(reconnectTimer);
	reconnectTimer = null;
}
function reconnectSchedule() {
	reconnectStop();
	if (!reconnectWanted() || document.visibilityState === 'hidden') return;
	let wait = RECONNECT_DELAYS[Math.min(reconnectIdx, RECONNECT_DELAYS.length - 1)];
	reconnectIdx++;
	reconnectTimer = setTimeout(reconnectCheck, wait * 1000);
}
function reconnectCheck() {
	reconnectStop();
	if (!reconnectWanted() || reconnectBusy) return;
	if (!navigator.onLine) return;// no network at all: the browser's online event restarts the checks
	reconnectBusy = true;
	reconnectLast = Date.now();
	apiFetch({
		type: "GET",
		dataType: "text",
		timeout: timeoutInternet,
		url: "/api/is-connected",
		success: function() {
			reconnectBusy = false;
			markOnline();
		},
		error: function() {
			reconnectBusy = false;
			reconnectSchedule();
		}
	});
}
// Start checking (or start over): called whenever the app finds itself without a connection.
function reconnectStart() {
	reconnectIdx = 0;
	reconnectSchedule();
}
// Check right away and reset the gap, at most every few seconds (focus events can come in quick succession).
function reconnectNow() {
	if (!reconnectWanted() || Date.now() - reconnectLast < 3000) return;
	reconnectIdx = 0;
	reconnectCheck();
}
// The server answered (is-connected, or a sync went through): the connection is back.
function markOnline() {
	reconnectStop();
	if (internetConn) return;
	internetConn = true;
	document.body.setAttribute('data-internet', 1);
	setOfflineState("system", 0);// turns off system-initiated Offline Mode; leaves the user's own choice alone
	if (appLaunched && (appLoc == "notepad")) notepadRefreshQuietly(notepadIdLocal);// catch up on changes made elsewhere meanwhile
}
document.addEventListener('visibilitychange', function() {
	if (document.visibilityState === 'visible') reconnectNow(); else reconnectStop();
});
window.addEventListener('focus', reconnectNow);

// load the locale JSON file
function loadLocale() {
	apiFetch({
		type: "GET",
		url: `/locales/${langCode}.json?v=${appVer}`,
		dataType: "json",
		success: function(data) {
			locale = data;
			document.documentElement.setAttribute('lang', data.core.lang_code);
			holdRelease('language');
		},
		error: function() {
			splashHandler("doa");// an app without language is unusable
		}
	});
}

// trigger on changes to network connection status
function updateOnlineStatus(event) {
	console.log(`Network connection status change: ${event.type}.`);
	networkConn = navigator.onLine ? true : false;
	if (!networkConn) {// if the network connection has been lost
		internetConn = false;
		document.body.setAttribute('data-internet', 0);
		setOfflineState("system", 1);
		reconnectStop();// nothing to check until the browser reports a network again
		if (!idbSupport) splashHandler("doa");// without either IndexedDB or a network connection, this app can't run
	} else {// if the network connection has been re-established
		apiFetch({
			type: "GET",
			dataType: "text",
			timeout: timeoutInternet,
			url: "/api/is-connected",
			success: function() {
				internetConn = false;// let markOnline() do the switch
				markOnline();
			},
			error: function(xhr, status, errorThrown) {
				internetConn = false;
				document.body.setAttribute('data-internet', 0);
				setOfflineState("system", 1);
				reconnectStart();
			}
		});
	}
}
window.addEventListener('online',  updateOnlineStatus);
window.addEventListener('offline', updateOnlineStatus);

// toggle offline mode state
// 0 = offline mode off (online); 1 = offline mode on via system coercion; 2 = offline mode on by user choice; 3 = unavailable (no IDB support)
function setOfflineState(userSystem, num, override) {
	if (override == "override") {
		// disregard all of the logic below and execute the request silently
		offlineState = num;
		document.body.setAttribute('data-offline-mode', offlineState);
		idbSnapshotUpdate("conn");
		return offlineState;
	}
	if (offlineState == 3) return null;// this variable can never be other than "3" in the absence of IDB support; bail
	let originalState = offlineState;
	if (typeof num !== 'undefined') {
		if (num == offlineState) return null;// the offline state is already the specified value; bail
		if ((offlineState == 2) && (num == 0) && (userSystem == "system")) {
			return null;// the user turned on offline mode and the system is trying to turn it off; don't let it
		} else if ((offlineState == 2) && (num == 1)) {
			return null;// the user had already turned offline mode on; don't let the system claim credit for it
		} else {
			offlineState = num;
		}
	} else {
		switch (offlineState) {
			case 0:
				offlineState = (userSystem == "user") ? 2 : 1;
				break;
			case 1:
				offlineState = 0;
				break;
			case 2:
				if (userSystem == "user") {
					offlineState = 0;
				} else {
					return null;// the user turned on offline mode and the system is trying to turn it off; don't let it
				}
				break;
		}
	}
	// commit the change to DOM attribute and IndexedDB
	document.body.setAttribute('data-offline-mode', offlineState);
	idbSnapshotUpdate("conn");
	// convey messaging via pop ups
	if (offlineState == 0) {
		if (userSystem == "user") popupMsg(locale.popup.offline.disabled_user, "green");
		if (userSystem == "system") popupMsg(locale.popup.offline.disabled_sys, "green");
	} else if (offlineState == 1) {
		popupMsg(locale.popup.offline.enabled_sys, "red");
	} else if (offlineState == 2) {
		popupMsg(locale.popup.offline.enabled_user, "red");
	}
	// back online: deliver whatever is waiting in the outbox
	if (offlineState == 0) outboxKick();
	return offlineState;
}

//** INDEXEDDB **//

// either build the core IDB object stores on first use, or retrieve the stored values, or determine IDB is unsupported
// then call holdRelease() to proceed with releasing the hold on document ready
function idbInit() {
	let os = 'snapshot';
	setTimeout(function() {// IndexedDB that never answers (a known Safari bug, or an upgrade blocked by another open tab): a reload fixes it
		if (!launchDone.has('database')) launchStall('database slow');
	}, launchDatabaseLimit);
	let dbCheckPromise = idb.openDB(idbDB);
	dbCheckPromise.catch(function() {
		// IndexedDB is supported but not accessible, probably as a result of private browsing mode.
		// Effectively, it's unsupported. Flag it as such. Proceed with application.
		if (!internetConn) {
			splashHandler("doa");// without either IndexedDB or an internet connection, this app can't run
		} else {
			idbSupport = false;
			document.body.setAttribute('data-idb-support', 0);
			setOfflineState("system", 3);// without IDB support, offline mode is unavailable
			loadLocale();// document hold release #4: load the default language code locale
			prepLaunchState();// document hold release #5: set core app variables
			holdRelease('database');// document hold release #6: no IDB to initialize, so skip it
		}
	});
	dbCheckPromise.then(function(db) {
		idbSupport = true;
		document.body.setAttribute('data-idb-support', 1);
		idbVersion = db.version;
		db.close();
		if (idbVersion == 1) {
			// V1 means application is running for the first time. Proceed to the build function where we upgrade to V2 and create core object stores.
			document.body.setAttribute('data-offline-mode', offlineState);
			loadLocale();// document hold release #4: load the default language code locale
			prepLaunchState();// document hold release #5: set core app variables
			idbBuild();
		} else {
			// any other version, pull stored variables
			idbPrepareOutbox().then(function() { return idbGetAll(os); }).then(function(snapshotArray) {// first, upgrade to the outbox (Sync v2) if needed
				for (let s=0; s<snapshotArray.length; s++) {
					if (snapshotArray[s]["entry"] == "conn") offlineState = snapshotArray[s]["offline"];
					if (snapshotArray[s]["entry"] == "count") {
						localPadCounter = snapshotArray[s]["padCount"];
						localNoteCounter = snapshotArray[s]["noteCount"];
					}
					if (snapshotArray[s]["entry"] == "pos") {
						snapshotLoc = snapshotArray[s]["loc"];
						snapshotNotepadIdLocal = snapshotArray[s]["npidLocal"];
						snapshotScroll = snapshotArray[s]["scrollPos"];
					}
				}
				document.body.setAttribute('data-offline-mode', offlineState);
				loadLocale();// document hold release #4: load the stored language code locale
				idbGetAll('catalog').then(function(catalogArray) {
					if (catalogArray.length == 0) {
						prepLaunchState();// document hold release #5: set core app variables
						holdRelease('database');// document hold release #6: completed IDB initialization
					} else {
						for (let c=0; c<catalogArray.length; c++) {
							catalog[catalogArray[c]["npidLocal"]] = {
								'npname': catalogArray[c]["npname"],
								'nphash': catalogArray[c]["nphash"],
								'npdesc': catalogArray[c]["npdesc"],
								'lastEdit': catalogArray[c]["lastEdit"],
								'lastOpen': catalogArray[c]["lastOpen"],
								'cid': catalogArray[c]["cid"]
							}
						}
						let cycles = 0;
						Object.keys(catalog).forEach(function(key) { let value = catalog[key];
							idbGetAll(key).then(function(notesArray) {
								cycles++;
								notepads[key] = {};
								for (let n=0; n<notesArray.length; n++) {
									notepads[key][notesArray[n]["idLocal"]] = {
										'idRemote': notesArray[n]["idRemote"],
										'org': notesArray[n]["org"],
										'color': notesArray[n]["color"],
										'isChecked': notesArray[n]["isChecked"],
										'text': notesArray[n]["text"],
										'lastEdit': notesArray[n]["lastEdit"],
										'cid': notesArray[n]["cid"]
									}
								}
								if (cycles == catalogArray.length) {
									prepLaunchState();// document hold release #5: set core app variables
									holdRelease('database');// document hold release #6: completed IDB initialization
								}
							});
						});
					}
				});
			});
		}
	});
	function idbBuild() {
		idbVersion++;
		let dbPromise = idb.openDB(idbDB, idbVersion, { upgrade: function(db) {
			let snapshotOS = db.createObjectStore(os, {keyPath: 'entry'});
			snapshotOS.createIndex('loc', 'loc', {unique: false});
			snapshotOS.createIndex('npidLocal', 'npidLocal', {unique: true});
			snapshotOS.createIndex('scrollPos', 'scrollPos', {unique: false});
			snapshotOS.createIndex('offline', 'offline', {unique: false});
			snapshotOS.createIndex('padCount', 'padCount', {unique: false});
			snapshotOS.createIndex('noteCount', 'noteCount', {unique: false});
			snapshotOS.createIndex('synced', 'synced', {unique: false});
			let catalogOS = db.createObjectStore('catalog', {keyPath: 'npidLocal'});
			catalogOS.createIndex('npname', 'npname', {unique: false});
			catalogOS.createIndex('nphash', 'nphash', {unique: false});
			catalogOS.createIndex('npdesc', 'npdesc', {unique: false});
			catalogOS.createIndex('lastEdit', 'lastEdit', {unique: false});
			catalogOS.createIndex('lastOpen', 'lastOpen', {unique: false});
			catalogOS.createIndex('synced', 'synced', {unique: false});
			db.createObjectStore('outbox', {keyPath: 'key'});// Sync v2: changes waiting to be sent (see sync.js)
		}});
		dbPromise.then(function(db) {
			let tx = db.transaction(os, 'readwrite');
			let store = tx.objectStore(os);
			let itemConn = { entry: "conn", offline: offlineState };
			let itemCount = { entry: "count", padCount: localPadCounter, noteCount: localNoteCounter };
			store.put(itemConn);
			store.put(itemCount);
			db.close();
			return tx.done;
		}).then(function() {
			console.log('First time visit. Core application object stores defined.');
			holdRelease('database');// document hold release #6: completed IDB initialization
		});
	}
}

// get all values from the specified object store; returns Promise
function idbGetAll(os) {
	if (!idbSupport) return;
	let dbPromise = idb.openDB(idbDB);
	return dbPromise.then(function(db) {
		let tx = db.transaction(os, 'readonly');
		let store = tx.objectStore(os);
		let val = store.getAll();
		db.close();
		return val;
	});
}

// update the IndexedDB snapshot object store
function idbSnapshotUpdate(whichEntry) {
	if (!idbSupport) return;
	const os = 'snapshot';
	let item, verbiage;
	switch (whichEntry) {
		case "pos":   item = { entry: "pos",   loc: appLoc, npidLocal: notepadIdLocal, scrollPos: window.scrollY }; verbiage = "position";      break;
		case "count": item = { entry: "count", padCount: localPadCounter, noteCount: localNoteCounter };            verbiage = "counters";      break;
		case "conn":  item = { entry: "conn",  offline: offlineState };                                             verbiage = "offline state"; break;
		default: return;
	}
	let dbPromise = idb.openDB(idbDB);
	return dbPromise.then(function(db) {
		let tx = db.transaction(os, 'readwrite');
		let store = tx.objectStore(os);
		store.put(item);
		db.close();
		return tx.done;
	}).then(function() {
		console.log(`Snapshot ${verbiage} updated:`, item);
		return item;
	});
}

// commit the current notepad hash, name, description, last edit timestamp, and sync status to the IndexedDB catalog object store
function idbCatalogUpdate() {
	if (!idbSupport) return;
	let os = 'catalog';
	let item = {
		npidLocal: notepadIdLocal,
		npname: catalog[notepadIdLocal]["npname"],
		nphash: catalog[notepadIdLocal]["nphash"],
		npdesc: catalog[notepadIdLocal]["npdesc"],
		lastEdit: catalog[notepadIdLocal]["lastEdit"],
		lastOpen: catalog[notepadIdLocal]["lastOpen"],
		cid: catalog[notepadIdLocal]["cid"]
	};
	let dbPromise = idb.openDB(idbDB);
	return dbPromise.then(function(db) {
		let tx = db.transaction(os, 'readwrite');
		let store = tx.objectStore(os);
		store.put(item);
		db.close();
		return tx.done;
	}).then(function() {
		console.log('Notepad details updated to catalog object store:', item);
		return item;
	});
}

// define a notepad's object store; only possible during a database version upgrade
function idbDefineNotepadOS(db, osNum) {
	let npOS = db.createObjectStore(osNum, {keyPath: 'idLocal'});
	npOS.createIndex('idRemote', 'idRemote', {unique: false});
	npOS.createIndex('org', 'org', {unique: false});
	npOS.createIndex('color', 'color', {unique: false});
	npOS.createIndex('isChecked', 'isChecked', {unique: false});
	npOS.createIndex('text', 'text', {unique: false});
	npOS.createIndex('lastEdit', 'lastEdit', {unique: false});
	npOS.createIndex('deleted', 'deleted', {unique: false});
	npOS.createIndex('synced', 'synced', {unique: false});
}

// save one notepad's catalog entry (idbCatalogUpdate saves the open one)
function idbCatalogRecordUpdate(npid) {
	return idb.openDB(idbDB).then(function(db) {
		let tx = db.transaction('catalog', 'readwrite');
		tx.objectStore('catalog').put(catalogRecord(npid));
		db.close();
		return tx.done;
	});
}

// create a new IndexedDB object store for the specified local notepad ID
function idbCreateNotepadOS(osNum) {
	idbVersion++;
	let dbPromise = idb.openDB(idbDB, idbVersion, { upgrade: function(db) { idbDefineNotepadOS(db, osNum); } });
	return dbPromise.then(function(db) {
		db.close();
		console.log(`Object store "${osNum}" created.`);
		return true;
	});
}

// delete the entire IndexedDB application database
function idbEmpty() {
	if (!idbSupport) return;
	let dbPromise = idb.deleteDB(idbDB);
	return dbPromise.then(function() {
		console.log(`Entire ${idbDB} IndexedDB database deleted.`);
		return true;
	});
}

//** PALETTE PICKER **//

let _pp = new Map();// stores picker state keyed by element
let _ppPopup = null;// singleton popup element, built once and reused
let _ppActiveEl = null;// trigger element whose picker is currently open

function _ppBuildPopup() {
	let popup = document.createElement('div');
	popup.className = 'pp-popup';
	let grid = document.createElement('div');
	grid.className = 'pp-grid';
	let lbl = document.createElement('div');
	lbl.className = 'pp-label';
	grid.appendChild(lbl);
	for (let i = 0; i < noteColorCount; i++) {
		let sw = document.createElement('button');
		sw.type = 'button';
		sw.className = 'pp-swatch';
		sw.innerHTML = icon('check');// shown on the active swatch (CSS)
		sw.style.backgroundColor = `var(--color-${i})`;
		sw.setAttribute('data-color-id', i);
		sw.addEventListener('click', function(e) {
			e.stopPropagation();
			if (_ppActiveEl) _ppSelectColor(_ppActiveEl, _pp.get(_ppActiveEl), i);
		});
		grid.appendChild(sw);
	}
	popup.appendChild(grid);
	popup.addEventListener('click', function(e) { e.stopPropagation(); });
	document.body.appendChild(popup);
	_ppPopup = popup;
}

function _ppPositionPopup(el) {
	let rect = el.getBoundingClientRect();
	let spaceBelow = window.innerHeight - rect.bottom;
	let popH = _ppPopup.offsetHeight || 130;
	if (spaceBelow < popH && rect.top > popH) {
		_ppPopup.style.top = `${rect.top + window.scrollY - popH - 4}px`;
	} else {
		_ppPopup.style.top = `${rect.bottom + window.scrollY + 4}px`;
	}
	let popW = _ppPopup.offsetWidth || 150;
	let leftPos = Math.min(rect.left, window.innerWidth - popW - 24);
	_ppPopup.style.left = `${leftPos}px`;
}

function _ppOpen(el, state) {
	if (state.open) { _ppClose(el, state); return; }
	if (_ppActiveEl && _ppActiveEl !== el) { let os = _pp.get(_ppActiveEl); if (os) _ppClose(_ppActiveEl, os); }
	let lbl = _ppPopup.querySelector('.pp-label');
	if (state.opts.label) { lbl.textContent = state.opts.label; lbl.style.display = ''; } else { lbl.style.display = 'none'; }
	_ppPopup.querySelectorAll('.pp-swatch').forEach(function(sw) { sw.classList.remove('active'); });
	if (state.colorId !== null && state.colorId !== undefined) {
		let activeSw = _ppPopup.querySelector(`.pp-swatch[data-color-id="${state.colorId}"]`);
		if (activeSw) activeSw.classList.add('active');
	}
	_ppActiveEl = el;
	_ppPopup.classList.add('pp-open');
	anim(_ppPopup, [{ opacity: 0 }, { opacity: 1 }], { duration: 300 });
	anim(_ppPopup.querySelector('.pp-grid'), [{ transform: 'scale(0)' }, { transform: 'scale(1)' }], { duration: 400, delay: 200, easing: 'cubic-bezier(.47,1.64,.41,.8)' });
	state.open = true;
	_ppPositionPopup(el);
	setTimeout(function() {
		state.onDocClick = function() { _ppClose(el, state); };
		document.addEventListener('click', state.onDocClick);
	}, 0);
}

function _ppSelectColor(el, state, colorId) {
	state.colorId = colorId;
	_ppClose(el, state);
	if (state.opts.change) state.opts.change.call(el, colorId);
}

function _ppClose(el, state) {
	if (_ppPopup) _ppPopup.classList.remove('pp-open');
	_ppActiveEl = null;
	state.open = false;
	if (state.onDocClick) {
		document.removeEventListener('click', state.onDocClick);
		state.onDocClick = null;
	}
}

function _ppGet(el) {
	let state = _pp.get(el);
	return state ? state.colorId : null;
}

function _ppSet(el, colorId) {
	let state = _pp.get(el);
	if (!state) return;
	state.colorId = (colorId !== null && colorId !== undefined) ? Number(colorId) : null;
}

function _ppClear(el) {
	let state = _pp.get(el);
	if (!state) return;
	if (state.onDocClick) document.removeEventListener('click', state.onDocClick);
	if (_ppActiveEl === el) { if (_ppPopup) _ppPopup.classList.remove('pp-open'); _ppActiveEl = null; }
	_pp.delete(el);
}

function _ppClearAll() {
	_pp.forEach(function(state) {
		if (state.onDocClick) document.removeEventListener('click', state.onDocClick);
	});
	_pp.clear();
	if (_ppPopup) _ppPopup.classList.remove('pp-open');
	_ppActiveEl = null;
}

//** STARTUP **//

// increment holdReleaseCurrent until it hits the target, then allow document ready
function holdRelease(step) {
	launchDone.add(step);
	holdReleaseCurrent++;
	if (holdReleaseCurrent >= holdReleaseTarget) {
		_appReady();
	}
}

// The connection check. Launch doesn't wait for it (since 7.2.0): the app opens from what's on the device straight away,
// taking the device's own network report as a first answer, and the check's result is applied once it arrives
// (connApply). On a connection that is there but barely works, this used to keep the splash up for up to 5 seconds.
// The exception is a browser tab on the old domain, which must know where it belongs before anything opens (move.js).
const launchWaits = (typeof waitForServer !== 'undefined') && waitForServer && !isInWebApp;
let connResult = null;// null while the check is running; then { ok: boolean }
let connApplyOnReady = false;
apiFetch({
	type: "GET",
	dataType: "text",
	timeout: timeoutInternet,
	url: "/api/is-connected",
	success: function(data, response) {
		movePrimary = response.headers.get('X-Anonynote-Primary');// only the old domain sends this (see move.js)
		connSettle(true);
	},
	error: function(xhr, status, errorThrown) {
		connSettle(false);// we are either offline, or have a poor connection -- the latter to be treated the same as the former
	},
	complete: function() {
		if (launchWaits) {
			holdRelease('connection');// document hold release #1: the connection check
			launchLocal();
		}
	}
});
if (!launchWaits) {
	holdRelease('connection');// document hold release #1: not waiting for the connection check
	launchLocal();
}

function connSettle(ok) {
	connResult = { ok: ok };
	if (launchWaits) internetConn = ok;
	else if (connApplyOnReady) connApply();
}

// The check's answer, once the app is running: go online or offline as it says (as the reconnect loop does).
function connApply() {
	if (connResult.ok) {
		internetConn = false;// so markOnline does its work even though launch assumed a connection
		markOnline();
	} else if (internetConn) {
		internetConn = false;
		document.body.setAttribute('data-internet', 0);
		setOfflineState("system", 1);
		reconnectStart();
	}
}

// Load what's on the device: language, IndexedDB, and where to launch to.
function launchLocal() {
	if (!('indexedDB' in window)) {// check for IndexedDB support
		if (internetConn) {
			idbSupport = false;
			document.body.setAttribute('data-idb-support', 0);
			setOfflineState("system", 3);// without IDB support, offline mode is unavailable
			loadLocale();// document hold release #4: load the default language code locale
			prepLaunchState();// document hold release #5: set core app variables
			holdRelease('database');// document hold release #6: no IDB to initialize, so skip it
		} else {
			splashHandler("doa");// without either IndexedDB or an internet connection, this app can't run
		}
	} else {
		idbInit();// initialize IndexedDB
	}
}

// Stylesheets load without holding up the first paint (see index.html), so the splash shows at once. Has this one been applied?
function stylesheetApplied(link) {
	return !!link && link.rel === 'stylesheet' && !!link.sheet;
}

// document hold release #2: wait for the Google Fonts stylesheet and the font itself, or bail after 3 seconds (the text
// then shows in a fallback font until it arrives)
Promise.race([
	new Promise(function(resolve) {
		if (!document.getElementById('font-css')) {// a page from before 7.2.0 (cached), which links the font normally
			document.fonts.ready.then(resolve, resolve);
			return;
		}
		let fontCheck = setInterval(function() {
			if (!stylesheetApplied(document.getElementById('font-css'))) return;
			clearInterval(fontCheck);
			Promise.all(['400 1em', '700 1em'].map(function(f) { return document.fonts.load(`${f} "Atkinson Hyperlegible Next"`); })).then(resolve, resolve);
		}, 50);
	}),
	new Promise(function(resolve) { setTimeout(resolve, 3000); })
]).then(function() { holdRelease('fonts'); });

setTimeout(function() {// stylesheets that never arrive keep the splash up (the app is never shown unstyled): offer a reload
	if (!launchDone.has('styles')) launchStall('stylesheets slow');
}, Math.max(0, launchStylesLimit - performance.now()));

let cssCheck = setInterval(function(){// document hold release #3: wait for all of the app's own stylesheets
	if (Array.from(document.querySelectorAll('link.app-css')).every(stylesheetApplied)) {
		holdRelease('styles');
		clearInterval(cssCheck);
	}
}, 50);

// set core application variables necessary for launch; depends upon an array of circumstances, including URL, offline state, and more
function prepLaunchState() {
	if ((isInWebApp) && (idbSupport) && (urlParams["override"] != 1)) {
		// scenario #1: this app is being loaded within a web app environment; launch from the IDB snapshot, overriding all other considerations
		if ((["notepad", "edit"].includes(snapshotLoc)) && (typeof catalog[snapshotNotepadIdLocal] !== 'undefined')) {
			appLoc = "notepad";
			notepadIdLocal = snapshotNotepadIdLocal;
			npScroll = snapshotScroll;
		}
		holdRelease('launch-state');
	} else if (window.location.pathname.substring(0,4) == "/np/") {
		// scenario #2: the URL is specifying a remote DB notepad hash
		let notepadHash = window.location.pathname.substring(4,10);
		let onDevice;
		for (let k in catalog) {// match on the hash: names change, a notepad's hash never does
			if (catalog[k]["nphash"] === notepadHash) onDevice = Number(k);
		}
		if ((typeof onDevice !== 'undefined') && !launchWaits) {
			// it's on this device: open it from here at once; buildNotepad brings it up to date from the server
			appLoc = "notepad";
			notepadIdLocal = onDevice;
			holdRelease('launch-state');
		} else if (([0, 3].includes(offlineState)) && (internetConn)) {
			apiFetch({
				type: "GET",
				url: "/api/find-notepad-by-hash",
				data: { nphash: notepadHash },
				success: function(postData) {
					if (postData["result"] == "success") {
						// that notepad was found in the remote database: proceed with setting variables
						appLoc = "notepad";
						for (let k in catalog) {// match on the hash: names change, a notepad's hash never does
							if (catalog[k]["nphash"] === notepadHash) notepadIdLocal = Number(k);
						}
						if (typeof notepadIdLocal === 'undefined') {
							localPadCounter++;
							notepadIdLocal = localPadCounter;
							idbSnapshotUpdate("count");
							catalog[notepadIdLocal] = {};
						}
						catalog[notepadIdLocal]['nphash'] = notepadHash;
						if (!hasPendingPad(notepadIdLocal)) {// a rename or description still waiting to be sent wins until it is
							catalog[notepadIdLocal]['npname'] = postData.npname;
							catalog[notepadIdLocal]['npdesc'] = ((postData.npdesc == "") || (postData.npdesc == null) || (typeof postData.npdesc === 'undefined')) ? void 0 : postData.npdesc;
							catalog[notepadIdLocal]['lastEdit'] = postData.lastEdit;
						}
					} else {
						// there was an error of one kind or another: flag the error and bail
						npLaunchFail = true;
					}
				},
				error: function(xhr, status, errorThrown) {
					// there was an error of one kind or another: flag the error and bail
					npLaunchFail = true;
				},
				complete: function() {
					holdRelease('launch-state');
				}
			});
		} else {
			// scenario #3: the user just tried calling a remote notepad in either offline mode, or without an internet connection
			// try to find the notepad in the local catalog
			for (let k in catalog) {
				if (catalog[k]["nphash"] == notepadHash) {
					// it was found: proceed with setting variables
					appLoc = "notepad";
					notepadIdLocal = Number(k);
				}
			}
			if (appLoc == "home") {
				// it was not found: flag the error and bail
				npLaunchFail = true;
			}
			holdRelease('launch-state');
		}
	} else if (window.location.pathname.substring(0,7) == "/local/") {
		// scenario #4: the URL is specifying a local notepad ID
		notepadIdLocal = Number(window.location.pathname.substring(7));
		if (typeof catalog[notepadIdLocal] !== 'undefined') {
			// that notepad was found in the catalog: proceed with setting variables
			appLoc = "notepad";
		} else {
			// that notepad was not found: roll back the notepad ID var, flag the error, and bail
			notepadIdLocal = void 0;
			npLaunchFail = true;
		}
		holdRelease('launch-state');
	} else {
		// scenario #5: the URL is not specifying a particular notepad; just bail
		holdRelease('launch-state');
	}
}

// Launch is stuck: show the splash's Reload button (if it isn't already up) and report, once, which launch steps are
// still waiting, so stalls on visitors' devices show up in the Worker's logs. Called by the stylesheet and database
// limits above, by the 7.5-second timer in index.html, and when the app can't run at all ("doa"). Never launches early.
let launchStallReported = false;
function launchStall(reason) {
	if (appLaunched) return;
	let btn = document.getElementById('splash-reload-button');
	if (btn) btn.style.visibility = 'visible';
	if (launchStallReported) return;
	launchStallReported = true;
	let waiting = launchSteps.filter(function(s) { return !launchDone.has(s); }).join(',') || 'none';
	reportClientError('launch-stall', `${reason}; waiting: ${waiting}; ${Math.round(performance.now())} ms; network: ${navigator.onLine ? 'yes' : 'no'}`);
}

// focus management: a view the app shows claims the focus itself, on a container that's focusable from code only
// (tabindex -1: no outline, no keyboard on phones), so nothing else decides where it lands. Without this, something
// outside the app (seen in one Chrome profile, on one notepad) put the caret in the notepad description at launch.
function focusView(el) {
	if (!el) return;
	if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
	el.focus({ preventScroll: true });
}

// at launch, hold that focus until the user first interacts: focus that lands in a text field before any click, tap or
// key didn't come from the user, so it goes back to the view. The guard removes itself at the first interaction.
function focusGuardUntilInteraction(el) {
	let release = function() {
		document.removeEventListener('focusin', onFocus, true);
		['pointerdown', 'keydown', 'touchstart'].forEach(function(t) { document.removeEventListener(t, release, true); });
	};
	let onFocus = function(e) {
		// after this focus event has run its course, so the field's own focus and blur handlers run in order
		if (e.target.matches && e.target.matches('input, textarea, [contenteditable]')) setTimeout(function() { focusView(el); }, 0);
	};
	document.addEventListener('focusin', onFocus, true);
	['pointerdown', 'keydown', 'touchstart'].forEach(function(t) { document.addEventListener(t, release, true); });
}

// clear or otherwise modify the splash screen
function splashHandler(toggle) {
	switch (toggle) {
		case "clear":
			outboxKick();// deliver anything left in the outbox from an earlier session
			document.body.classList.remove("noscroll"); {
			appLaunched = true;
			splashOutro();
			break;
		} case "doa": {
			launchStall('cannot run');
			if (typeof splashTimeout !== 'undefined') clearTimeout(splashTimeout);
			splashOutroRun = null;// stop an outro that may be running
			document.body.classList.add("noscroll");
			const _splash = document.getElementById('splash');
			_splash.innerHTML = "<button type='button' class='button transparent' onclick='window.location.reload();'>" + icon('warning', 'error') + "</button>";
			_splash.style.display = '';
			_splash.style.pointerEvents = '';
			_splash.style.backgroundColor = '';
			break;
		}
	}
}

// The browser and status bars (theme-color) take the current theme's header color.
function themeColorSync() {
	let meta = document.querySelector('meta[name="theme-color"]');
	let color = getComputedStyle(document.body).getPropertyValue('--primary').trim();
	if (meta && color) meta.setAttribute('content', color);
}

// The splash screen's exit: an eraser rubbing out the blue in streaky back-and-forth sweeps, top to bottom, over a second.
// The app underneath takes taps from the first moment. With Reduce Motion on, a short fade instead.
// The spinner only appears after half a second (inline CSS in index.html); once it has, it stays at least half a second,
// so it can never flash. Before 7.2.0 the splash simply vanished, which on a fast launch was a distracting blink.
const SPLASH_ERASE_MS = 1000;
let splashOutroRun = null;
function splashOutro() {
	const _splash = document.getElementById('splash');
	if (splashOutroRun || _splash.style.display === 'none') return;// already leaving, or gone
	const run = splashOutroRun = {};
	if (typeof splashTimeout !== 'undefined') clearTimeout(splashTimeout);// the inline Reload-button timer (index.html)
	_splash.style.pointerEvents = 'none';// the app is usable while the splash leaves
	const finish = function() {
		if (splashOutroRun !== run) return;
		splashOutroRun = null;
		_splash.innerHTML = '';
		_splash.style.display = 'none';
		_splash.style.backgroundColor = '';
		_splash.style.opacity = '';
	};
	// spinner shown at 0.5 s (from the start of the page): keep it until 1 s
	const sinceStart = performance.now();
	const hold = (sinceStart > 500 && sinceStart < 1000) ? 1000 - sinceStart : 0;
	setTimeout(function() {
		if (splashOutroRun !== run) return;
		_splash.querySelectorAll('.loading-circle, #splash-reload-button').forEach(function(el) { el.style.visibility = 'hidden'; });
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !document.createElement('canvas').getContext) {
			anim(_splash, [{ opacity: 1 }, { opacity: 0 }], { duration: 200, onDone: finish });
			return;
		}
		splashErase(_splash, run, finish);
	}, hold);
}

// Paint the blue onto a canvas, then rub it out with an eraser-shaped brush along a zigzag path.
function splashErase(_splash, run, finish) {
	const W = window.innerWidth, H = window.innerHeight, dpr = Math.min(window.devicePixelRatio || 1, 2);
	const cv = document.createElement('canvas');
	cv.width = Math.ceil(W * dpr); cv.height = Math.ceil(H * dpr);
	const ctx = cv.getContext('2d');
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	ctx.fillStyle = getComputedStyle(_splash).backgroundColor;// the theme's color (set before first paint, in index.html)
	ctx.fillRect(0, 0, W, H);
	_splash.appendChild(cv);
	_splash.style.backgroundColor = 'transparent';// the canvas is the blue now
	const E = Math.max(80, Math.min(W, H) * 0.3);// the eraser's width on screen
	// the eraser's footprint: a soft-edged band whose strength wanders across its width, so each pass leaves streaks
	// along its direction of travel, as rubber that doesn't press evenly does; overlapping passes finish the job
	const brush = document.createElement('canvas');
	brush.width = Math.ceil(E * 0.3 * dpr); brush.height = Math.ceil(E * dpr);
	const bctx = brush.getContext('2d');
	let n = Math.random();
	for (let y = 0; y < brush.height; y++) {
		n = Math.min(1, Math.max(0, n + (Math.random() - 0.5) * 0.35 / dpr));
		const edge = Math.min(1, Math.min(y, brush.height - 1 - y) / (brush.height * 0.12));
		bctx.fillStyle = `rgba(0,0,0,${(0.06 + 0.22 * n) * edge})`;
		bctx.fillRect(0, y, brush.width, 1);
	}
	// the path: long, slightly slanted sweeps, back and forth, from top to bottom
	const gap = E * 0.62, passes = Math.ceil((H + E) / gap) + 1, pts = [];
	for (let i = 0; i < passes; i++) {
		const y = -E * 0.3 + i * gap;
		pts.push((i % 2) ? [W + E * 0.5, y + gap * 0.35] : [-E * 0.5, y]);
	}
	const lens = [0];
	for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
	const total = lens[lens.length - 1];
	let seg = 1;
	const pointAt = function(d) {
		while (seg < lens.length - 1 && lens[seg] < d) seg++;
		const t = (d - lens[seg - 1]) / ((lens[seg] - lens[seg - 1]) || 1), a = pts[seg - 1], b = pts[seg];
		return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, Math.atan2(b[1] - a[1], b[0] - a[0])];
	};
	const easeInOut = function(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; };
	const SWEEP = 0.85;// share of the time spent sweeping; in the rest, whatever the strokes missed fades out
	const STEP = 2.5;// pixels between stamps of the eraser
	const wobble = Math.random() * 10;
	let done = 0, start = null;
	ctx.globalCompositeOperation = 'destination-out';
	const frame = function(now) {
		if (splashOutroRun !== run) return;
		if (start === null) start = now;
		const t = Math.min(1, (now - start) / SPLASH_ERASE_MS);
		const target = easeInOut(Math.min(1, t / SWEEP)) * total;
		for (let d = done; d <= target; d += STEP) {
			const p = pointAt(d);
			const jitter = Math.sin(d / 37 + wobble) * E * 0.06;// a hand isn't steady
			ctx.save();
			ctx.translate(p[0] - Math.sin(p[2]) * jitter, p[1] + Math.cos(p[2]) * jitter);
			ctx.rotate(p[2]);
			ctx.drawImage(brush, -E * 0.15, -E / 2, E * 0.3, E);
			ctx.restore();
			done = d + STEP;
		}
		if (t > SWEEP) cv.style.opacity = 1 - (t - SWEEP) / (1 - SWEEP);
		if (t < 1) requestAnimationFrame(frame); else finish();
	};
	requestAnimationFrame(frame);
}

//** STATUS & INDICATORS **//

// update menu bar status indicator icon: the spinner only for actions slower than STATUS_SPIN_DELAY, the check
// briefly after, and the warning until the next success
function statusIndicator(toggle) {
	let _si = document.getElementById('icon-status');
	let _sii = _si.querySelector('.icon');
	let active = statusComplete === 0 || animShown(_si, 'display');// an action was under way, or the indicator is up
	window.clearTimeout(statusTimer);
	switch (toggle) {
		case "process":
			statusComplete = 0;
			statusTimer = window.setTimeout(function() {
				iconSet(_sii, 'refresh', 'icon-spin');
				statusIconToggle(true);
			}, STATUS_SPIN_DELAY);
			break;
		case "success":
			statusComplete = 1;
			if (!active) break;
			iconSet(_sii, 'check');
			statusIconToggle(true);
			statusTimer = window.setTimeout(function() { statusIconToggle(false); }, STATUS_CHECK_MS);
			break;
		case "error":
			statusComplete = 1;
			if (!active) break;
			iconSet(_sii, 'warning');
			statusIconToggle(true);
			break;
		case "hide":
			statusComplete = 1;
			iconSet(_sii, null);
			statusIconToggle(false);
			break;
	}
}

// scale the menu bar status indicator icon in or out
function statusIconToggle(show) {
	animToggle(document.getElementById('icon-status'), 'display', show, { transform: 'scale(0)' }, { transform: 'scale(1)' }, { duration: 200 });
}

// display a popup message on screen bottom
// duration: milliseconds to display before auto-dismiss; otherwise null for sticky (dismissed by user)
// onDismiss: optional string, the onclick function call for the dismiss button (defaults to 'popupDismiss();')
function popupMsg(popupTxt, optColor, duration, onDismiss) {
	if (typeof duration === 'undefined') duration = timeoutPopup;
	let dismissFn = (typeof onDismiss !== 'undefined') ? onDismiss : 'popupDismiss();';
	clearTimeout(window.popupTimeout);
	let _ps = document.getElementById('popup-status');
	_ps.classList.remove('red', 'green', 'blue', 'yellow', 'sticky');
	if (typeof optColor !== 'undefined') _ps.classList.add(optColor);
	if (duration === null) {
		document.getElementById('popup-msg').innerHTML = popupTxt + icon('close', '', `id="popup-dismiss" role="button" aria-label="${locale.general.close}" onclick="${dismissFn}"`, locale.general.close);
		_ps.classList.add('sticky');
		popupToggle(true);
	} else {
		document.getElementById('popup-msg').innerHTML = popupTxt;
		popupToggle(true);
		window.popupTimeout = setTimeout(function() {
			popupToggle(false);
		}, duration);
	}
}

// slide the popup message in or out
function popupToggle(show) {
	let _ps = document.getElementById('popup-status');
	if (!show) _ps.classList.remove('sticky');
	animToggle(_ps, 'show', show, { opacity: 0, transform: 'translateY(80px)' }, { opacity: 1, transform: 'translateY(0)' }, { duration: 500, easing: 'ease-in-out' });
}

// dismiss a sticky popup message
function popupDismiss() {
	clearTimeout(window.popupTimeout);
	popupToggle(false);
}

// show the PWA install prompt popup if conditions are met
// service worker updates: when a new version's service worker takes over this page (it activates immediately),
// the page is still running the old code, so offer a reload. Called from the registration in index.php.
function swWatchUpdates(registration) {
	let hadController = !!navigator.serviceWorker.controller;
	navigator.serviceWorker.addEventListener('controllerchange', function() {
		if (!hadController) { hadController = true; return; }// first install: this page already runs the current version
		_appReadyPromise.then(function() {
			popupMsg(`${locale.popup.update_available} <a href="#" onclick="window.location.reload(); return false;">${locale.general.reload}</a>`, void 0, null);
		});
	});
	// a home-screen app can stay open for days without a page load, so also check for an update when it's brought back
	// to the foreground (at most every 10 minutes)
	let lastCheck = Date.now();
	document.addEventListener('visibilitychange', function() {
		if ((document.visibilityState === 'visible') && (Date.now() - lastCheck > 10 * 60 * 1000)) {
			lastCheck = Date.now();
			registration.update().catch(function() {});
		}
	});
}

function showInstallPrompt() {
	if (isInWebApp) return;
	if (!deferredPrompt || localStorage.getItem("_installPromptShown")) return;
	popupMsg(`<a href="#" onclick="installPromptAccept(); return false;">${locale.popup.install}</a>`, void 0, null, 'installPromptDismiss();');
}

// user tapped the install link: trigger the native install dialog
function installPromptAccept() {
	if (!deferredPrompt) return;
	deferredPrompt.prompt();
	deferredPrompt.userChoice.then(function() {
		deferredPrompt = null;
		localStorage.setItem("_installPromptShown", "1");
		popupDismiss();
	});
}

// user dismissed the install prompt with the X: don't show it again
function installPromptDismiss() {
	localStorage.setItem("_installPromptShown", "1");
	deferredPrompt = null;
	popupDismiss();
}

//** NAVIGATION **//

// update the display URL and store location information
function updateState(appLocation, pushAction) {
	let pushObject, pushTitle, pushURL;
	switch (appLocation) {
		case "home":
			pushObject = { loc: 'home' };
			pushTitle = `${locale.core.app_name} - ${locale.app.tagline}`;
			pushURL = "/";
			notepadIdLocal = void 0;
			break;
		case "notepad":
			pushObject = { loc: 'notepad', npidLocal: notepadIdLocal };
			pushTitle = `${catalog[notepadIdLocal]["npname"]} - ${locale.core.app_name}`;
			pushURL = (typeof catalog[notepadIdLocal]["nphash"] !== 'undefined') ? `/np/${catalog[notepadIdLocal]["nphash"]}` : `/local/${notepadIdLocal}`;
			break;
		case "edit":
			pushTitle = `${catalog[notepadIdLocal]["npname"]} - ${locale.core.app_name}`;
			break;
		default:
			return;
	}
	if (pushAction == "replace") {
		history.replaceState(pushObject, pushTitle, pushURL);
	} else if (pushAction == "push") {
		history.pushState(pushObject, pushTitle, pushURL);
	}
	document.title = pushTitle;
	appLoc = appLocation;
	idbSnapshotUpdate("pos");
}

// present the homepage
function buildHome(dir) {
	switch (dir) {
		case "start":
			statusIndicator("success");
			document.getElementById('home').classList.add('active-loc');
			updateState("home", "replace");
			document.getElementById('notepad-input').focus();
			splashHandler("clear");
			break;
		case "jump":
			_ppClearAll();// close and clear all palette picker state
			document.querySelectorAll('.active-loc').forEach(function(el) { el.innerHTML = ''; el.removeAttribute('style'); el.classList.remove('active-loc'); });
			let _np2 = document.getElementById('notepad'); _np2.innerHTML = ''; _np2.removeAttribute('style');// just in case the jump was from the edit dialog
			window.scrollTo(0, 0);
			let _home = document.getElementById('home'); _home.classList.add('active-loc'); _home.removeAttribute('style');
			let _ni = document.getElementById('notepad-input'); _ni.value = ''; _ni.focus();
			document.getElementById('find-notepad-button').classList.add('disabled');
			stickyButtonsToggle("hide");
			updateState("home", "jump");
			break;
		case "backward":
			if (typeof quickAddFocusOut !== 'undefined') {
				clearTimeout(quickAddFocusOut);
				quickAddFocusOut = void 0;
			} else {
				stickyButtonsToggle("hide");
			}
			anim('#notepad', [
				{ opacity: 1, transform: 'translateX(0%)' },
				{ opacity: 0, transform: 'translateX(50%)' }
			], { duration: speed, easing: ease.inOutQuad, onDone: function() {
				updateState("home", "push");
				_ppClearAll();// close and clear all palette picker state
				let _np = document.getElementById('notepad'); _np.innerHTML = ''; _np.removeAttribute('style'); _np.classList.remove('active-loc');
				document.getElementById('home').classList.add('active-loc');
				window.scrollTo(0, 0);
				document.getElementById('notepad-input').value = '';
				document.getElementById('find-notepad-button').classList.add('disabled');
				anim('#home', [
					{ opacity: 0, transform: 'translateX(-50%)' },
					{ opacity: 1, transform: 'translateX(0%)' }
				], { duration: speed, easing: ease.inOutQuad, onDone: function() {
					document.getElementById('notepad-input').focus();
				} });
			} });
			break;
	}
}

// find the notepad db entry based on the name
function findNotepadByName(pad) {
	if (pad == "") {
		popupMsg(locale.popup.empty, "red");
		return;
	}
	if ([0, 3].includes(offlineState)) {// if online, MySQL query
		apiFetch({
			type: "POST",
			url: "/api/find-notepad-by-name",
			data: JSON.stringify({
				npname: pad
			}),
			beforeSend: function() {
				userControl("lock");
				statusIndicator("process");
			},
			success: function(postData) {
				if (postData["result"] == "is-empty") {
					errorModal();
				} else {
					for (let k in catalog) {// match on the hash: names change, a notepad's hash never does
						if (catalog[k]["nphash"] === postData.nphash) notepadIdLocal = Number(k);
					}
					if (typeof notepadIdLocal === 'undefined') {
						localPadCounter++;
						notepadIdLocal = localPadCounter;
						idbSnapshotUpdate("count");
						catalog[notepadIdLocal] = {};
					}
					catalog[notepadIdLocal]['nphash'] = postData.nphash;
					catalog[notepadIdLocal]['lastOpen'] = getUnixTimestamp();
					if (!hasPendingPad(notepadIdLocal)) {// a rename or description still waiting to be sent wins until it is
						catalog[notepadIdLocal]['npname'] = postData.npname;
						catalog[notepadIdLocal]['npdesc'] = ((postData.npdesc == "") || (postData.npdesc == null) || (typeof postData.npdesc === 'undefined')) ? void 0 : postData.npdesc;
						catalog[notepadIdLocal]['lastEdit'] = postData.lastEdit;
					}
					idbCatalogUpdate();
					buildNotepad("forward");
				}
			}
		});
	} else {// if offline, search IDB catalog; failing to find it, create it here (it reaches the server through the outbox)
		for (let k in catalog) {
			if (catalog[k]["npname"] === pad) notepadIdLocal = Number(k);
		}
		if (typeof notepadIdLocal === 'undefined') {
			localPadCounter++;
			notepadIdLocal = localPadCounter;
			catalog[notepadIdLocal] = {
				'npname': pad,
				'nphash': undefined,
				'npdesc': undefined,
				'lastEdit': getUnixTimestamp(),
				'lastOpen': getUnixTimestamp(),
				'cid': newCid()// receipt ID, so a resent creation can't make a second notepad
			}
			notepads[notepadIdLocal] = {};
			idbSnapshotUpdate("count");
			recordPadChange(notepadIdLocal, 'create', ['name', 'desc']);
		}
		buildNotepad("forward");
	}
}

// find the notepad db entry based on the hash; used when opening a notepad from the localStorage-restored recent notepads list
function findNotepadByHash(hash) {
	for (let k in catalog) {
		if (catalog[k]["nphash"] === hash) {
			notepadIdLocal = Number(k);
			buildNotepad("forward");
			return;
		}
	}
	apiFetch({
		type: "GET",
		url: "/api/find-notepad-by-hash",
		data: { nphash: hash },
		beforeSend: function() {
			userControl("lock");
			statusIndicator("process");
		},
		success: function(postData) {
			if (postData["result"] == "success") {
				localPadCounter++;
				notepadIdLocal = localPadCounter;
				idbSnapshotUpdate("count");
				catalog[notepadIdLocal] = {
					'npname': postData.npname,
					'nphash': hash,
					'npdesc': ((postData.npdesc == "") || (postData.npdesc == null) || (typeof postData.npdesc === 'undefined')) ? void 0 : postData.npdesc,
					'lastEdit': postData.lastEdit,
					'lastOpen': getUnixTimestamp()
				};
				idbCatalogUpdate();
				buildNotepad("forward");
			}
		}
	});
}

// build or re-build the recently opened notepads list
// home page, web app mode only, max 10; hidden when turned off in Settings
function buildRecentNotepads() {
	if (!isInWebApp) return;
	let _rnw = document.getElementById('recent-notepads-wrapper');
	if ((!showRecent) || (Object.keys(catalog).length == 0)) {
		_rnw.style.display = 'none';
		return;
	} else {
		_rnw.style.display = '';
	}
	let _rn = document.getElementById('recent-notepads');
	_rn.innerHTML = '';
	let catalogOrdered = [];
	Object.keys(catalog).forEach(function(key) {
		let value = catalog[key];
		catalogOrdered[key] = { "npidLocal": key, "npname": value["npname"], "lastOpen": value["lastOpen"] };
	});
	catalogOrdered.sort(function(a, b){return b.lastOpen - a.lastOpen}).slice(0, 10).forEach(function(c) {
		_rn.insertAdjacentHTML('beforeend', [
			'<div class="recent-row">',
			`	<button type="button" class="button large full-width white recent-open" onclick="notepadIdLocal=${c.npidLocal};buildNotepad('forward');">${escapeHtml(c.npname)}</button>`,
			`	<button type="button" class="recent-remove" aria-label="${locale.app.recent_remove}" title="${locale.app.recent_remove}" onclick="removeRecentModal(${c.npidLocal});">${icon('close')}</button>`,
			'</div>'
		].join("\n"));
	});
	document.getElementById('recent-notepads-button').classList.remove('active');
	animStop(_rn);
	_rn.style.maxHeight = '0px';
}

// does this notepad have changes still waiting to reach the server?
function recentPending(npid) {
	return hasPendingPad(npid) || (pendingNoteMarkers(npid).size > 0);
}

// confirm removing a notepad from the recent list; warn = it still has unsent changes that removal would lose
function removeRecentModal(npid, warn) {
	if (!catalog[npid]) return;
	let strings = locale.modal.recent_remove;
	let question = strings.question.replace('{name}', function() { return escapeHtml(catalog[npid]["npname"]); });
	let detail = (!warn) ? strings.detail : (catalog[npid]["nphash"] ? strings.unsynced : strings.unsaved);
	let modalContent = [
		icon('close', '', `id="modal-close" role="button" aria-label="${locale.general.close}" onclick="modalToggle('off');"`, locale.general.close),
		'<div class="row modal-window-wrapper-top">',
		`	<p>${question}</p>`,
		`	<p class="smaller">${detail}</p>`,
		'</div>',
		'<div class="row modal-window-wrapper-bottom">',
		`	<button type="button" class="color red button large" aria-label="${locale.general.yes}" onclick="removeRecentConfirm(${Number(npid)}, ${warn ? 'true' : 'false'});">${locale.general.yes}</button>`,
		`	<button type="button" class="color green button large" aria-label="${locale.general.no}" onclick="modalToggle('off');">${locale.general.no}</button>`,
		'</div>'
	].join("\n");
	document.getElementById('modal-window').innerHTML = modalContent;
	modalToggle("on");// already open when swapping in the warning: then this does nothing
	if ((!warn) && recentPending(npid)) outboxKick();// start sending now, so it is likely done by the time they answer
}

// remove a notepad from this device (the server copy is untouched); first give unsent changes a chance to go out
async function removeRecentConfirm(npid, warned) {
	if ((!warned) && recentPending(npid)) {
		document.querySelectorAll('#modal-window button').forEach(function(b) { b.disabled = true; });
		modalForce = true;
		await outboxFlush();// returns at once when offline, or when another send is running (then we wait on it below)
		let until = Date.now() + 5000;
		while (recentPending(npid) && (Date.now() < until) && navigator.onLine && (offlineState != 2)) {
			await new Promise(function(r) { setTimeout(r, 300); });
		}
		modalForce = false;
		if (recentPending(npid)) {// couldn't send: say what will be lost and let them decide
			removeRecentModal(npid, true);
			return;
		}
	}
	await outboxForgetNotepad(npid);
	if (notepadIdLocal == npid) notepadIdLocal = void 0;
	modalToggle("off");
	buildRecentNotepads();
}

//** NOTEPAD **//

// open the specified notepad
function returnToNotepad(scrPos, elem) {
	anim('#edit', [
		{ opacity: 1, transform: 'translateX(0%)' },
		{ opacity: 0, transform: 'translateX(50%)' }
	], { duration: speed, easing: ease.inOutQuad, onDone: function() {
		_ppClear(document.getElementById('edit-color-selector'));
		let _edit = document.getElementById('edit'); _edit.innerHTML = ''; _edit.removeAttribute('style'); _edit.classList.remove('active-loc');
		document.getElementById('notepad').classList.add('active-loc');
		if (typeof scrPos === 'undefined') {
			window.scrollTo(0, 0);
		} else {
			window.scrollTo(0, scrPos);
		}
		stickyButtonsToggle("show");
		updateState("notepad", "jump");
		anim('#notepad', [
			{ opacity: 0, transform: 'translateX(-50%)' },
			{ opacity: 1, transform: 'translateX(0%)' }
		], { duration: speed, easing: ease.inOutQuad, onDone: function() {
			// Linkify must run after the animation completes. During initial notepad build, Linkify runs before any layout is painted so visibility is irrelevant.
			// When returning from edit, the notepad is already in the rendered layout and iOS withholds geometry for off-screen transformed elements, making Linkify unreliable mid-animation.
			if (typeof elem !== 'undefined') linkifyInit(elem);
		} });
	} });
}

// redraw the open notepad from memory, without asking the server
function buildNotepadFromMemory(arg) {
	buildNotepad(arg, void 0, void 0, true);
}

function buildNotepad(arg, scrPos, elem, fromMemory) {
	let renderFrom = function(records) {
		let ordered = Object.keys(records).map(function(k) { return [Number(k), records[k]]; })
			.filter(function(e) { return !e[1]["deleted"]; })
			// highest org first; notes sharing an org (old data has some) by server ID, as the server orders them; never-synced last
			.sort(function(a, b) { return (b[1]["org"] - a[1]["org"]) || ((a[1]["idRemote"] || Number.MAX_SAFE_INTEGER) - (b[1]["idRemote"] || Number.MAX_SAFE_INTEGER)); });
		let allNotes = "";
		ordered.forEach(function(e) { allNotes += rowBuilder(e[0], e[1]["idRemote"], e[1]["color"], e[1]["isChecked"], e[1]["text"]); });
		buildNotepadRender(arg, scrPos, elem, ordered.length > 0, allNotes);
	};
	if (fromMemory) {
		renderFrom(notepads[notepadIdLocal] || {});
		return;
	}
	// launching into a notepad this device has notes for: show them at once, and bring them up to date from the server behind
	if ((arg == "start") && [0, 3].includes(offlineState) && (typeof catalog[notepadIdLocal]["nphash"] !== 'undefined') &&
		notepads[notepadIdLocal] && Object.keys(notepads[notepadIdLocal]).length) {
		let npid = notepadIdLocal;
		renderFrom(notepads[npid]);
		notepadRefreshQuietly(npid);
		return;
	}
	if ([0, 3].includes(offlineState) && (typeof catalog[notepadIdLocal]["nphash"] !== 'undefined')) {// if online and notepad hash is defined, MySQL query
		apiFetch({
			type: "GET",
			url: "/api/build-notepad",
			data: {
				nphash: catalog[notepadIdLocal]["nphash"]
			},
			beforeSend: function() {
				userControl("lock");
				statusIndicator("process");
			},
			success: function(postData) {
				if (postData["result"] == "hashfail") {
					errorModal("manual", locale.modal.error.critical);
					return;
				}
				if (postData["npname"] === null) {// the notepad no longer exists on the server (removed from the database)
					notepadGone(notepadIdLocal, arg);
					return;
				}
				let npdescCheck = ((postData["npdesc"] == "") || (postData["npdesc"] == null) || (typeof postData["npdesc"] === 'undefined')) ? void 0 : postData["npdesc"];
				if ((!hasPendingPad(notepadIdLocal)) && ((catalog[notepadIdLocal]["npname"] != postData["npname"]) || (catalog[notepadIdLocal]["npdesc"] != npdescCheck))) {
					catalog[notepadIdLocal]["npname"] = postData["npname"];
					catalog[notepadIdLocal]["npdesc"] = npdescCheck;
					catalog[notepadIdLocal]["lastEdit"] = postData["lastEdit"];
					idbCatalogUpdate();
				}
				let serverNotes = [];
				for (let i=0; i<postData["size"]; i++) serverNotes.push(postData[i]);
				// keep notes with changes still waiting in the outbox, so loading can never wipe unsent work
				idbNotepadMerge(notepadIdLocal, serverNotes).then(function(merged) {
					notepads[notepadIdLocal] = merged;
					renderFrom(merged);
				});
			}
		});
	} else {// if offline, pull from IDB catalog
		renderFrom(notepads[notepadIdLocal] || {});
	}
}

// Load an open notepad from the server without getting in the way: no loading overlay, no error messages (the connection
// check deals with being offline). The notes are merged and saved at once; the screen is redrawn only if something
// changed, and only while the user isn't in the middle of something, so nothing they are doing is interrupted.
function notepadRefreshQuietly(npid, attempt) {
	attempt = attempt || 0;
	if ((typeof npid === 'undefined') || !catalog[npid] || (typeof catalog[npid]["nphash"] === 'undefined') || ![0, 3].includes(offlineState)) return;
	let shown = function() { return (appLoc == "notepad") && (notepadIdLocal == npid); };
	let snapshot = function() {
		let c = catalog[npid] || {}, n = notepads[npid] || {};
		return JSON.stringify([c["npname"], c["npdesc"] || "", Object.keys(n).sort().map(function(k) { let r = n[k]; return [k, r["idRemote"], r["org"], r["color"], r["isChecked"], r["text"]]; })]);
	};
	let editsAtRequest = localEdits[npid] || 0;
	apiFetch({
		type: "GET",
		url: "/api/build-notepad",
		data: { nphash: catalog[npid]["nphash"] },
		success: function(postData) {
			if (!catalog[npid] || (postData["result"] != "success")) return;
			// changed here while the request was out: this copy may predate a change already sent, which a merge would then
			// take for a deletion made elsewhere. Ask again (twice at most; the next visit catches up anyway).
			if ((localEdits[npid] || 0) !== editsAtRequest) {
				if (attempt < 2) setTimeout(function() { notepadRefreshQuietly(npid, attempt + 1); }, 1500);
				return;
			}
			if (postData["npname"] === null) {// the notepad no longer exists on the server
				if (shown()) notepadGone(npid, "refresh");
				return;
			}
			let before = snapshot();// what's on screen now (compared after merging, to redraw only if something changed)
			let npdescCheck = ((postData["npdesc"] == "") || (postData["npdesc"] == null)) ? void 0 : postData["npdesc"];
			if ((!hasPendingPad(npid)) && ((catalog[npid]["npname"] != postData["npname"]) || (catalog[npid]["npdesc"] != npdescCheck))) {
				catalog[npid]["npname"] = postData["npname"];
				catalog[npid]["npdesc"] = npdescCheck;
				catalog[npid]["lastEdit"] = postData["lastEdit"];
				if (idbSupport) idbCatalogRecordUpdate(npid);
			}
			let serverNotes = [];
			for (let i = 0; i < postData["size"]; i++) serverNotes.push(postData[i]);
			idbNotepadMerge(npid, serverNotes).then(function(merged) {
				notepads[npid] = merged;
				if (snapshot() === before) return;// the device copy was already current
				notepadRedrawWhenIdle(npid, 0);
			});
		},
		error: function() {}
	});
}

// Is the user in the middle of something on the notepad screen that a redraw would disturb?
function notepadBusy() {
	let a = document.activeElement;
	if (a && a.closest && a.closest('#notepad') && a.matches('input, textarea, [contenteditable]')) return true;// typing (quick add, name, description)
	let qa = document.getElementById('quick-add-input');
	if (qa && qa.value !== '') return true;
	if (document.getElementById('modal').classList.contains('display')) return true;
	if (document.querySelector('#notepad-body .tools-disp, #notepad-body .sortable-chosen, #np-rename-input') || _ppActiveEl) return true;
	if (typeof touchStatus !== 'undefined') return true;
	let sel = window.getSelection && window.getSelection();
	if (sel && !sel.isCollapsed && sel.anchorNode && document.getElementById('notepad').contains(sel.anchorNode)) return true;// selecting text to copy
	return false;
}

// Redraw the notepad with what's now in memory, once the user is idle (checked every second, for up to a minute; after
// that the next visit to the notepad shows it).
function notepadRedrawWhenIdle(npid, tries) {
	if ((appLoc != "notepad") || (notepadIdLocal != npid) || (tries > 60)) return;
	if (notepadBusy()) {
		setTimeout(function() { notepadRedrawWhenIdle(npid, tries + 1); }, 1000);
		return;
	}
	buildNotepadFromMemory("refresh");
}

function buildNotepadRender(arg, scrPos, elem, hasNotes, allNotes) {
	statusIndicator("success");
	let previousScroll, keepOpen;
	if (arg == "refresh") {
		previousScroll = window.scrollY;
		// a refresh redraws every row: remember which notes were expanded (local IDs survive it) and reopen them below
		keepOpen = new Set(Array.from(document.querySelectorAll('#notepad-body .note.note-open')).map(function(n) { return n.closest('.note-row').getAttribute('data-local-id'); }));
	}
	let _npEl = document.getElementById('notepad');
	if (_npEl.innerHTML.trim() !== '') {
		_ppClearAll();// close and clear all palette picker state
		_npEl.innerHTML = '';
	}
	let notepadTop = [
		'<div id="notepad-top">',
		'	<div id="np-top-row">',
		'		<div id="np-rename" class="h1"></div>',
		'	</div>',
		'	<div id="np-desc"></div>',
		'	<div id="notepad-btns">',
		`		<button id="home-button" type="button" class="button responsive" aria-label="${locale.notepad.home}" onclick="buildHome('backward');">`,
		`			${icon('home')}<span> ${locale.notepad.home}</span>`,
		'		</button>',
		`		<button id="delete-all-modal-button" type="button" class="button color red responsive" aria-label="${locale.notepad.delete_all}" onclick="deleteAllModal();">`,
		`			${icon('trash')}<span> ${locale.notepad.delete_all}</span>`,
		'		</button>',
		`		<button id="sort-modal-button" type="button" class="button color orange responsive" aria-label="${locale.notepad.sort}" onclick="sortModal();">`,
		`			${icon('sliders')}<span> ${locale.notepad.sort}</span>`,
		'		</button>',
		`		<button id="expand-all-button" type="button" class="button color accent responsive disabled" aria-label="${locale.notepad.expand_all}" title="${locale.notepad.expand_all}" onclick="notesExpandAll();">`,
		`			${icon('expand')}<span class="expand-all-label"> ${locale.notepad.expand_all}</span>`,
		'		</button>',
		`		<button id="json-modal-button" type="button" class="button color blue responsive" aria-label="${locale.notepad.api}" onclick="apiModal();">`,
		`			${icon('code')}<span> ${locale.notepad.api}</span>`,
		'		</button>',
		`		<button id="refresh-button" type="button" class="button color green responsive" aria-label="${locale.notepad.refresh}" onclick="buildNotepad('refresh');">`,
		`			${icon('redo')}<span> ${locale.notepad.refresh}</span>`,
		'		</button>',
		'	</div>',
		'	<div id="quick-add"><form>',
		`		<input id="quick-add-input" type="text" aria-label="${locale.notepad.quick_add_placeholder}" placeholder="${locale.notepad.quick_add_placeholder}" onkeydown="return event.key!=='Enter';"/>`,
		`		<button id="quick-add-button" type="submit" class="button color cyan square disabled" aria-label="${locale.notepad.quick_add_label}" onclick="quickAdd();">${icon('enter')}</button>`,
		'	</form></div>',
		'</div>'
	].join("\n");
	document.getElementById('notepad').insertAdjacentHTML('beforeend', notepadTop);
	if (typeof catalog[notepadIdLocal]["nphash"] === 'undefined') document.getElementById('json-modal-button').classList.add('disabled');
	// fill in top with additional elements
	fillNotepadName();
	fillNotepadDesc();
	// add listeners to quick add input
	let _qai = document.getElementById('quick-add-input');
	let _qab = document.getElementById('quick-add-button');
	_qai.addEventListener('input', function() {
		if (this.value == "") {
			_qab.classList.add('disabled');
		} else {
			_qab.classList.remove('disabled');
		}
	});
	_qai.addEventListener('keyup', function(e) {
		if ((e.key === "Enter") && (!_qab.classList.contains('disabled'))) {
			_qab.click();
		}
	});
	_qai.addEventListener('focusin', function() {
		if (typeof quickAddFocusOut !== 'undefined') {
			clearTimeout(quickAddFocusOut);
			quickAddFocusOut = void 0;
		} else {
			stickyButtonsToggle("hide");
		}
	});
	_qai.addEventListener('focusout', function() {
		quickAddFocusOut = setTimeout(function() { stickyButtonsToggle("show"); quickAddFocusOut = void 0; }, 100);
	});
	// check for presence of notes and build accordingly
	if (!hasNotes) {
		// no notes = no notepad
		notepadRoot("destroy");
	} else {
		// create the notepad root
		notepadRoot("create");
		// populate notes
		document.getElementById('notepad-body').insertAdjacentHTML('beforeend', allNotes);
		// reopen notes that were expanded before a refresh, before the scroll position is restored (notesMeasure folds any
		// that are no longer long)
		if (keepOpen && keepOpen.size) document.querySelectorAll('#notepad-body .note-row').forEach(function(r) { if (keepOpen.has(r.getAttribute('data-local-id'))) r.querySelector('.note').classList.add('note-open'); });
		// toggle the state of the Check All button
		setCheckAllState();
		// Linkify these notes
		linkifyInit("all");
	}
	// open user control
	userControl("open");
	// animate it in
	switch (arg) {
		case "start":
			document.getElementById('notepad').classList.add('active-loc');
			stickyButtonsToggle("show");
			splashHandler("clear");
			focusView(document.getElementById('notepad'));
			focusGuardUntilInteraction(document.getElementById('notepad'));
			if (typeof scrPos !== 'undefined') window.scrollTo(0, scrPos);
			updateState("notepad", "replace");
			catalog[notepadIdLocal]["lastOpen"] = getUnixTimestamp();
			idbCatalogUpdate();
			showInstallPrompt();
			break;
		case "refresh":
			window.scrollTo(0, previousScroll);
			break;
		case "jump":
			let _activeLoc = document.querySelector('.active-loc');
			if (_activeLoc && _activeLoc.id == "home") {
				_activeLoc.classList.remove('active-loc'); _activeLoc.removeAttribute('style');
			} else if (_activeLoc) {
				_activeLoc.innerHTML = ''; _activeLoc.classList.remove('active-loc'); _activeLoc.removeAttribute('style');
			}
			document.getElementById('notepad').classList.add('active-loc');
			focusView(document.getElementById('notepad'));
			stickyButtonsToggle("show");
			updateState("notepad", "jump");
			catalog[notepadIdLocal]["lastOpen"] = getUnixTimestamp();
			idbCatalogUpdate();
			buildRecentNotepads();
			showInstallPrompt();
			break;
		case "forward":
			catalog[notepadIdLocal]["lastOpen"] = getUnixTimestamp();
			idbCatalogUpdate();
			anim('#home', [
				{ opacity: 1, transform: 'translateX(0%)' },
				{ opacity: 0, transform: 'translateX(-50%)' }
			], { duration: speed, easing: ease.inOutQuad, onDone: function() {
				document.getElementById('home').classList.remove('active-loc'); document.getElementById('home').removeAttribute('style');
				document.getElementById('notepad').classList.add('active-loc'); focusView(document.getElementById('notepad'));
				window.scrollTo(0, 0);
				stickyButtonsToggle("show");
				updateState("notepad", "push");
				anim('#notepad', [
					{ opacity: 0, transform: 'translateX(50%)' },
					{ opacity: 1, transform: 'translateX(0%)' }
				], { duration: speed, easing: ease.inOutQuad, onDone: function() {
					buildRecentNotepads();
					showInstallPrompt();
				} });
			} });
			break;
	}
}

// rename the notepad
function renameNotepad(action) {
	switch (action) {
		case "edit":
			let renameHtml = '<input id="np-rename-input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"/>';
			document.getElementById('np-rename').innerHTML = renameHtml;
			let _nri = document.getElementById('np-rename-input');
			_nri.value = catalog[notepadIdLocal]["npname"];
			_nri.addEventListener('input', function() {
				if (this.value == "") {
					if (!this.classList.contains('warning')) this.classList.add('warning');
				} else {
					if (this.classList.contains('warning')) this.classList.remove('warning');
					if ([...charSplitter.segment(this.value)].length >= npnameMaxChar) { this.value = [...charSplitter.segment(this.value)].slice(0, npnameMaxChar).map(function(s){return s.segment;}).join(''); }
				}
			});
			_nri.addEventListener('keyup', function(e) {
				if (e.key === "Enter") {
					if ((this.value != "") && (!this.classList.contains('warning'))) {
						renameNotepad("save");
					}
				} else if (e.key === "Escape") {
					renameNotepad("cancel");
				}
			});
			_nri.addEventListener('focusout', function() {
				renameNotepad("save");
			});
			_nri.focus();
			if (typeof quickAddFocusOut !== 'undefined') {
				clearTimeout(quickAddFocusOut);
				quickAddFocusOut = void 0;
			} else {
				stickyButtonsToggle("hide");
			}
			break;
		case "save":
			if (_renameSaving) return;
			// variables, objects, arrays; conditions for early bailing
			let proposedName = document.getElementById('np-rename-input').value;
			let formerName = catalog[notepadIdLocal]["npname"];
			if (proposedName == "") return;
			if (proposedName == formerName) {
				renameNotepad("cancel");
				return;
			}
			for (let k in catalog) {// another notepad on this device already has that name
				if ((k != notepadIdLocal) && (catalog[k]["npname"] == proposedName)) {
					document.getElementById('np-rename-input').classList.add('warning');
					popupMsg(locale.popup.rename, "red");
					return;
				}
			}
			_renameSaving = true;
			let applyRename = function(name) {
				catalog[notepadIdLocal]["npname"] = name;
				catalog[notepadIdLocal]["lastEdit"] = getUnixTimestamp();
				document.getElementById('np-rename-input').value = name;
				fillNotepadName();// replaces the input, which fires its focusout -> save; the guard below is still up, so that returns early
				_renameSaving = false;
				stickyButtonsToggle("show");
				updateState("notepad", "replace");
			};
			let queueRename = function() {// via the outbox: works offline; a name taken by then gets a number (and a notice)
				applyRename(proposedName);
				recordPadChange(notepadIdLocal, catalog[notepadIdLocal]["nphash"] ? 'update' : 'create', ['name']);
			};
			if ([0, 3].includes(offlineState) && catalog[notepadIdLocal]["nphash"] && !hasPendingPad(notepadIdLocal)) {
				// online: ask the server directly, so a taken name can be corrected on the spot
				apiFetch({
					type: "POST",
					url: "/api/rename-notepad",
					data: JSON.stringify({
						npname: proposedName,
						nphash: catalog[notepadIdLocal]["nphash"]
					}),
					beforeSend: function() {
						userControl("lock");
						statusIndicator("process");
					},
					success: function(postData) {
						userControl("open");
						switch (postData["result"]) {
							case "success":
								statusIndicator("success");
								applyRename(postData.npname);
								catalog[notepadIdLocal]["lastEdit"] = postData.lastEdit;
								idbCatalogUpdate();
								break;
							case "actionfail":
								_renameSaving = false;
								statusIndicator("error");
								document.getElementById('np-rename-input').classList.add('warning');
								popupMsg(locale.popup.rename, "red");
								break;
							default:// is-empty or hashfail
								document.getElementById('np-rename-input').value = formerName;
								fillNotepadName();
								_renameSaving = false;
								stickyButtonsToggle("show");
								errorModal("manual", locale.modal.error.critical);
								break;
						}
					},
					error: function() {// no connection after all: queue it instead
						userControl("open");
						statusIndicator("error");
						queueRename();
					}
				});
			} else {
				queueRename();
			}
			break;
		case "cancel":
			_renameSaving = true;
			stickyButtonsToggle("show");
			fillNotepadName();
			_renameSaving = false;
			break;
			
	}
}

// change the notepad description
function changeNotepadDesc() {
	// conditions for early bailing
	if (catalog[notepadIdLocal]["npdesc"] == document.getElementById('np-desc-textarea').value) return;
	if ((typeof catalog[notepadIdLocal]["npdesc"] === 'undefined') && (document.getElementById('np-desc-textarea').value == "")) return;
	catalog[notepadIdLocal]["npdesc"] = (document.getElementById('np-desc-textarea').value == "") ? void 0 : document.getElementById('np-desc-textarea').value;
	catalog[notepadIdLocal]["lastEdit"] = getUnixTimestamp();
	recordPadChange(notepadIdLocal, catalog[notepadIdLocal]["nphash"] ? 'update' : 'create', ['desc']);
}

// The server says this notepad doesn't exist (it was removed from the database): forget it on this device, including
// any changes still waiting to be sent, and fall back to the home page with a message instead of an empty, nameless page.
function notepadGone(npid, arg) {
	outboxForgetNotepad(npid);
	notepadIdLocal = void 0;
	if (document.getElementById('home').classList.contains('active-loc')) {// opened from the home page: just stay there
		userControl("open");
		statusIndicator("error");
		updateState("home", "replace");
	} else if (arg == "start") {// launching straight into it
		userControl("open");
		buildHome("start");
	} else {// coming back to it (Back button, refresh)
		userControl("open");
		statusIndicator("error");
		buildHome("jump");
		updateState("home", "replace");// "jump" leaves the address alone; don't leave the dead /np/ link in the address bar
	}
	buildRecentNotepads();
	popupMsg(locale.popup.find_notepad_launch_fail, "red");
}

// create or destroy the notepad root as a result of it becoming empty or getting its first note
// also handle the display of buttons in response
function notepadRoot(ntpdstate) {
	switch (ntpdstate) {
		case "create":
			let _ne = document.getElementById('notepad-empty'); if (_ne) _ne.remove();
			let notepadContent = [
				'<div id="notepad-table">',
				'	<div id="notepad-header">',
				'		<div class="col-1"></div>',
				'		<div class="col-2">',
				`			<button id="color-change-all-button" type="button" class="button empty palette color-selector" aria-label="${locale.notepad.change_colors}" title="${locale.notepad.change_colors}">`,
				'				' + icon('palette') + '',
				'			</button>',
				'		</div>',
				'		<div class="col-3">',
				`			<button id="check-all-button" type="button" class="button empty checkbox" aria-label="${locale.notepad.check_all}" title="${locale.notepad.check_all}" data-check-state="0" onclick="checkAllBox();">`,
				'					' + icon('box') + icon('box-checked') + icon('box-partial'),
				'			</button>',
				'		</div>',
				'		<div class="col-4">',
				'			<i id="logo-nphead"><svg  version="1.1" xmlns="http://www.w3.org/2000/svg" class="logo-nphead-svg" viewBox="0 0 122 32"><path class="logo-nphead-path" d="M117.41,11.35c.1.2.1.2,0,.7-.2,1.69-2.3,2.89-3.7,3.59a4.64,4.64,0,0,0-2.3,1.2,1.57,1.57,0,0,0,.2,2.19c1.1,1,4,.7,5.29.3,1-.3,1.9-.8,2.9-1s2.8,0,2,1.39c-.6,1.1-2.4,1.69-3.4,2.09a13.62,13.62,0,0,1-5.29.7,6.71,6.71,0,0,1-3.1-.7A3.39,3.39,0,0,1,108,19a19.15,19.15,0,0,1-.1-2.39,1,1,0,0,0-.1-.3c-.6-.2-.7-.8-.8-1.3a1.8,1.8,0,0,1,1.3-2.29.44.44,0,0,0,.3-.4c.1-.2.1-.5.2-.7s0-.4-.3-.4c-1.1.1-2.1.2-3.2.4a15,15,0,0,1-2,.2c-.4,0-.5.2-.6.5-.2,1.39-.4,3-.7,4.28-.4,1.79-.4,3.59-.9,5.28a1.39,1.39,0,0,1-1.2.7c-.7-.1-1.4-.2-1.7-1a.6.6,0,0,1-.1-.4,7.22,7.22,0,0,1,.4-2.49c.4-1.69.5-3.49.9-5.18.1-.4.1-1.1.2-1.39s0-.4-.3-.4l-3.8.3a1.63,1.63,0,0,1-1.7-1.3,2.24,2.24,0,0,1,.1-1.39c.2-.5.6-.6,1.1-.6s1.1.1,1.7.1c1,0,2.1-.1,3.1-.2a.45.45,0,0,0,.3-.3c.2-1.1.3-2,.4-3.09l.2-1.39c.1-.5,0-.9.1-1.39a9.31,9.31,0,0,1,.4-1.59,1.27,1.27,0,0,1,1.6-.8,5.36,5.36,0,0,1,1.1.5.81.81,0,0,1,.4.8c-.4,2.19-.4,1.39-.8,3.59-.2,1.2-.1,2.19-.3,3.39-.1.4,0,.4.4.4,1.9-.1,3.7-.2,5.59-.2.3,0,.6.1.8.1a4.87,4.87,0,0,0,1.2-.1,4.75,4.75,0,0,1,3.7.2,4.69,4.69,0,0,1,2.5,2.29v.3m-4.3-.3c-.2,0-.4.1-.6.1a2,2,0,0,0-1.2,1c-.1.5.5.6.9.6a2.23,2.23,0,0,0,1.3-.6c.3-.2.8-.6.6-1A1.1,1.1,0,0,0,113.12,11Z"/><path class="logo-nphead-path" d="M88.55,8.16a5.42,5.42,0,0,1,1.9.3,4.48,4.48,0,0,1,2,1.2,6,6,0,0,1,.7,1,1.92,1.92,0,0,1,.3,1,21.53,21.53,0,0,1,.1,3.59,9.85,9.85,0,0,1-1.4,4.38A5.63,5.63,0,0,1,89.94,22a3.6,3.6,0,0,1-4.4-.4,7.51,7.51,0,0,1-2.3-3.79,7.1,7.1,0,0,1-.1-4.09,16.51,16.51,0,0,1,.6-1.59c.2-.3,0-.4-.3-.5s-.4-.2-.5-.5c-.2-.8.2-1.2,1.1-1.49a8,8,0,0,0,1.6-.8,5.09,5.09,0,0,1,1.7-.7Zm-2.6,7a6.92,6.92,0,0,0,.5,2.49c.2.6.8,2.09,1.8,1.79.8-.2,1.4-1.39,1.7-2a7.8,7.8,0,0,0,1.3-5.08,2.35,2.35,0,0,0-.9-1.59,3.72,3.72,0,0,0-2.1-.2,2.25,2.25,0,0,0-1.8,1.69,15.44,15.44,0,0,0-.4,2.09C86,14.64,85.95,15,85.95,15.14Z"/><path class="logo-nphead-path" d="M74.36,9.56c0,.3-.1.5-.1.8,0,.1,0,.1.1.2s.1-.1.2-.1a4.33,4.33,0,0,1,2.6-2,3.44,3.44,0,0,1,2.6.5c1.3.7,1.5,2,1.7,3.19a21.5,21.5,0,0,1,.2,4.38c-.1,1.79-.3,3.69-.5,5.48,0,.4-.2.6-.7.5-.3-.1-.6.2-.9.2a1.8,1.8,0,0,1-.9-.4,1.2,1.2,0,0,1-.5-.5c-.5-.8.1-1.49.2-2.19.1-1.39.3-2.89.5-4.28a7.75,7.75,0,0,0-.3-3.69.37.37,0,0,0-.1-.3s-.3-.5-1-.1A10.33,10.33,0,0,0,75,14.34a30.21,30.21,0,0,0-2.3,6.58,1.69,1.69,0,0,0-.1.7c0,.7-.5,1.1-1.3,1h-.5a1.82,1.82,0,0,1-1.3-.8c-.4-.7-.1-1.3,0-2,.2-1.3.5-2.59.7-3.89.2-1.1.3-2.09.5-3.19l.6-3.89a1.6,1.6,0,0,1,2.2-1C73.86,8.36,74.46,8.76,74.36,9.56Z"/><path class="logo-nphead-path" d="M68.37,12.44c-.3,2.79-.4,4.78-.8,7.17-.2,1.2-.5,2.39-.7,3.79a15.13,15.13,0,0,1-2.8,5.68A6,6,0,0,1,60,32a4.1,4.1,0,0,1-4.1-2.19c-.7-1.39-1.5-3.79.3-4.38,2.6-.5,1,2.29,2.5,3.39s3.9-1.59,4.69-3.39a26.07,26.07,0,0,0,1.7-7.07c0-.1-.1-.2-.1-.3l-.2.2A18.06,18.06,0,0,1,63,20.32c-1,.9-1.8,1.89-3.4,2a2.1,2.1,0,0,1-1.8-1,6.81,6.81,0,0,1-.9-4.18c.2-1.69.6-3.49.9-5.18a11.16,11.16,0,0,1,.8-2.59c.3-.7.9-.9,1.8-.8a1.48,1.48,0,0,1,1.3,1.2,5.25,5.25,0,0,1-.4,2.49c-.3,1.3-.8,2.49-1.1,3.79-.1.4-.8,2.79.3,2.49.6-.2,1.1-1,1.5-1.39a15.53,15.53,0,0,0,1.6-2A11.19,11.19,0,0,0,65,11.55l.3-1.79a1.27,1.27,0,0,1,1-1.1A2.17,2.17,0,0,1,68,9c.7.5.7,1.1.6,1.89A3.88,3.88,0,0,0,68.37,12.44Z"/><path class="logo-nphead-path" d="M47.19,10.15c0,.5.1.9.1,1.3,0,.1.1.3.1.4l.3-.3c.7-.9,1.4-1.39,2.1-2.29a2.73,2.73,0,0,1,1.2-.9c1.5-.7,2.2-.4,3.2.8a6.15,6.15,0,0,1,1.1,3.69,20.36,20.36,0,0,1,.1,3.49c-.1,1.59-.4,3.69-.6,5.28a1,1,0,0,1-.7.8,3.93,3.93,0,0,1-1.4.3,1.11,1.11,0,0,1-.7-1.59,12.08,12.08,0,0,0,.7-5V12.25c0-.5.2-1.89-.7-1.79-.5,0-.8.5-1,.8a40.29,40.29,0,0,0-3,7.47c-.3,1.1-.5,1.59-.8,2.79a1.42,1.42,0,0,1-.8.9c-1,.6-2.3.2-2.4-.8a4,4,0,0,1,.3-1.49,13,13,0,0,0,.5-5.88c-.2-1.49-.4-3-.5-4.48a1,1,0,0,1,.6-.9,1.51,1.51,0,0,1,2,.3A3.79,3.79,0,0,1,47.19,10.15Z"/><path class="logo-nphead-path" d="M32,17.73a6.51,6.51,0,0,1,.4-3.39,1.38,1.38,0,0,1,.3-.4,1,1,0,0,0,0-1.3c-.2-.3,0-.5.1-.9a5.55,5.55,0,0,1,3.7-3.29,4.36,4.36,0,0,1,3.7.2,2.78,2.78,0,0,1,1.8,2,15.79,15.79,0,0,1,.7,2,11.17,11.17,0,0,1-.3,3.19,17.94,17.94,0,0,1-1.6,3.79,6.1,6.1,0,0,1-3.4,3.09,2.88,2.88,0,0,1-2.7-.1,6.4,6.4,0,0,1-2.8-4.48C32.11,17.93,32,17.83,32,17.73Zm3.1.2c.1.4.3,1,.5,1.59,0,.1.1.2.2.3A.71.71,0,0,0,37,20a4.73,4.73,0,0,0,1-1,11.06,11.06,0,0,0,2.3-5.88A3.05,3.05,0,0,0,40.1,11a1.37,1.37,0,0,0-.5-.8,2.28,2.28,0,0,0-2.8.4c-.5.7-1.4,1.1-1.1,2.09a.75.75,0,0,1-.2.4c0,.1-.1.2-.1.3a2.75,2.75,0,0,0-.1.9A7.09,7.09,0,0,0,35.11,17.93Z"/><path class="logo-nphead-path" d="M30.61,14a24.75,24.75,0,0,1-.8,6.08,20.26,20.26,0,0,1-.9,2.19,1.56,1.56,0,0,1-1.4.6,1.59,1.59,0,0,1-1.2-.4c-.3-.3-.7-1-.5-1.39,1.3-1.89,1.5-4.38,1.7-6.58a18.18,18.18,0,0,0-.2-3.29.75.75,0,0,0-.2-.4c-.1.1-.3.1-.4.2a11.06,11.06,0,0,0-3.6,4.48c-.8,1.69-1.5,3.49-2.3,5.28-.1.4-.2.7-.3,1.1a.81.81,0,0,1-.9.7c-.4,0-.7.2-1.1,0a2.76,2.76,0,0,1-1.3-1.1c-.3-.6,0-1,.2-1.39A12.49,12.49,0,0,0,19,14.84c.1-1.39.2-2.79.4-4.09v-1c-.1-.7,0-.8.8-1.1a1.69,1.69,0,0,1,1.7.2c.6.3.6.9.7,1.49v.3c.1-.1.2-.1.3-.2a9.78,9.78,0,0,1,3.3-2.29,3.21,3.21,0,0,1,1.4-.1,2.75,2.75,0,0,1,2.2,1.49c.2.8.4,1.49.6,2.29A17.85,17.85,0,0,0,30.61,14Z"/><path class="logo-nphead-path" d="M15,8.66v1.1c0,.5,0,.7.6.6a5,5,0,0,1,1.2-.2c.2,0,.7-.2.8,0s-.7.5-.9.5c.4,0,1.7-.5,2,0s-1,.8-1.3.9c.1,0,.2-.1.3-.1-.8.3-1.6.6-2.5.9-.2.1-.3.2-.3.4-.2,1.49-.3,2.89-.6,4.38a25.77,25.77,0,0,0-.4,4.78,1,1,0,0,1-1.5,1A2.55,2.55,0,0,1,11,20c.4-2.19.7-4.48,1.1-6.68.1-.4-.1-.4-.4-.4-.9.2-.6.3-1.4.6-1.8.6-3.6,1.39-5.39,2.09a.82.82,0,0,0-.4.6c-.4,1.69-.8,3.49-1.2,5.18-.3.1-.3.3-.3.6a1.11,1.11,0,0,1-1.4.9c-.9,0-1.2-.7-1.6-1.3-.1-.1,0-.3,0-.4.3-1.1.7-2.29,1-3.39l.6-2.39a4,4,0,0,0,0-1.1,1.34,1.34,0,0,1,.2-.9c.4-.4.4-.9.6-1.39.4-1.59.8-1.89,1.3-3.49.5-1.2.7-1.49,1.2-2.59l1.6-3c1.3-1.89,1.2-1.89,2-2.49a1.85,1.85,0,0,1,1.3-.4c1.8.3,2.8,2.19,3.7,3.59.4.9,0,0,.8,2.09A17.27,17.27,0,0,1,15,8.66Zm-2.8.3c-.1-.6-.1-.8-.2-1.2-.4-1.39-2-5.38-3.3-3s-.5,1-.9,1.59a13.16,13.16,0,0,0-.9,1.69,28.23,28.23,0,0,0-1.7,4.09v.3h.3c1.2-.4,2.3-.7,3.5-1.1a19.64,19.64,0,0,1,3-.8.21.21,0,0,0,.2-.2Z"/></svg></i>',
				'		</div>',
				'	</div>',
				'	<div id="notepad-body"></div>',
				'</div>'
			].join("\n");
			document.getElementById('notepad').insertAdjacentHTML('beforeend', notepadContent);
			// make the notes sortable and movable
			notepadSortable = new Sortable(document.getElementById('notepad-body'), {
				animation: 150,
				handle: '.sort-button',
				delay: 150,
				delayOnTouchOnly: true,
				ghostClass: 'sortable-placeholder',
				onEnd: function() {
					reorderEntry();
				}
			});
			document.getElementById('delete-all-modal-button').classList.remove('disabled');
			document.getElementById('sort-modal-button').classList.remove('disabled');
			break;
		case "destroy":
			_ppClearAll();// close and clear all palette picker state
			if (notepadSortable) { notepadSortable.destroy(); notepadSortable = null; }
			let _nt = document.getElementById('notepad-table'); if (_nt) _nt.remove();
			let npEmptyContent = [
				'<div id="notepad-empty">',
				'	<i id="empty-folder">',
				'		<svg id="empty-folder-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle class="folder-bkg" cx="50" cy="50" r="49"/><path class="folder-otl" d="M47.7,71.36s-8.79,0-9.6,0c-3.18,0-6.21,0-9.63,0a20,20,0,0,1-3.19-.2,2.22,2.22,0,0,1-2.12-2.48c0-1.7,0-3.39,0-5.09q.06-13.87.11-27.75a6.63,6.63,0,0,1,.06-1,2.78,2.78,0,0,1,2.87-2.5c1.16,0,2.34,0,3.51,0,.85,0,1.6,0,2-.9.17-.46.45-.89.66-1.34a2,2,0,0,1,2-1.19h9.55c1.68,0,3.36,0,5,0a1.59,1.59,0,0,1,1.6,1c.25.52.53,1,.74,1.58a1.26,1.26,0,0,0,1.37.89c3.88,0,7.76-.07,11.64-.09,2,0,4,0,5.94,0a2.88,2.88,0,0,1,3,2.91c0,.83,0,1.67,0,2.5s.15.89.87.89h6.24c.24,0,.47,0,.7,0A1.79,1.79,0,0,1,82.7,41c-.23.85-.53,1.68-.83,2.51-1,2.76-2,5.51-3,8.27Q76.18,59.36,73.48,67c-.21.58-.41,1.16-.61,1.74a3.49,3.49,0,0,1-3.55,2.61c-3.46,0-3.46,0-10.39.06-3.74,0-3.74,0-11.23,0Z"/><path class="folder-bkg" d="M81.12,40.38c0,.2,0,.07-.06.29s-1,2.85-1.52,4.26-1.14,3-1.7,4.52c-.71,1.89-1.41,3.77-2.1,5.66-1.55,4.23-3,8.49-4.54,12.74-.38,1.07-1,1.33-2.06,1.33-12.76,0-25.46,0-38.22,0h-5c-.27,0-.33-.12-.28-.4a3.06,3.06,0,0,1,.13-.43c.83-2.32,1.69-4.63,2.51-6.95s1.56-4.56,2.36-6.84c.93-2.66,1.89-5.33,2.84-8q.89-2.43,1.79-4.87a7.41,7.41,0,0,1,.4-.86,1.14,1.14,0,0,1,1.13-.55H76.29c1.58,0,1.24,0,4,0h.58C81,40.29,81.14,40.27,81.12,40.38Z"/></svg>',
				'	</i>',
				`	<p class="larger">${locale.notepad.empty_msg}</p>`,
				`	<p class="ital">${locale.notepad.empty_tip}</p>`,
				'</div>'
			].join("\n");
			document.getElementById('notepad').insertAdjacentHTML('beforeend', npEmptyContent);
			document.getElementById('delete-all-modal-button').classList.add('disabled');
			document.getElementById('sort-modal-button').classList.add('disabled');
			break;
	}
}

// fill in notepad name element
function fillNotepadName() {
	let npnameContent = [
		'<div id="np-name-wrapper">',
		`	<div id="np-name" onclick="renameNotepad('edit');">${escapeHtml(catalog[notepadIdLocal]["npname"])}</div>`,
		'</div>'
	].join("\n");
	document.getElementById('np-rename').innerHTML = npnameContent;
}

// fill in notepad description element
function fillNotepadDesc() {
	let npdescContent = [
		`<textarea id="np-desc-textarea" class="break-word" spellcheck="false" placeholder="${locale.notepad.desc_placeholder}" rows="1"></textarea>`,
		`<span id="np-desc-label"><span id="np-desc-char">0</span>/${npdescMaxChar} ${locale.notepad.desc_char}</span>`
	].join("\n");
	document.getElementById('np-desc').innerHTML = npdescContent;
	let _ndta = document.getElementById('np-desc-textarea');
	let _ndChar = document.getElementById('np-desc-char');
	let _ndLabel = document.getElementById('np-desc-label');
	function resizeDesc() {
		_ndta.style.height = 'auto';
		_ndta.style.height = _ndta.scrollHeight + 'px';
	}
	if (typeof catalog[notepadIdLocal]["npdesc"] !== 'undefined') _ndta.value = catalog[notepadIdLocal]["npdesc"];
	// fit the height whenever the width changes (first layout, window resize, the font size step at 480px): the text
	// rewraps or resizes, and a height measured once would leave a gap below it or cut it off
	let _ndWidth = 0;
	new ResizeObserver(function() {
		if (_ndta.offsetWidth === _ndWidth || _ndta.offsetHeight === 0) return;
		_ndWidth = _ndta.offsetWidth;
		resizeDesc();
	}).observe(_ndta);
	_ndta.addEventListener('input', resizeDesc);
	_ndta.addEventListener('keydown', function(e) {
		if (e.key === "Enter") {
			e.preventDefault();
			_ndta.blur();
		} else if (
			e.key !== "Backspace" && e.key !== "Delete" &&
			e.key !== "PageUp" && e.key !== "PageDown" &&
			e.key !== "End" && e.key !== "Home" &&
			e.key !== "ArrowLeft" && e.key !== "ArrowUp" &&
			e.key !== "ArrowRight" && e.key !== "ArrowDown" &&
			!e.ctrlKey && !e.metaKey &&
			[...charSplitter.segment(_ndta.value)].length >= npdescMaxChar
		) {
			e.preventDefault();// block all other keys if at the character limit
		}
	});
	_ndta.addEventListener('keyup', function(e) {
		_ndChar.textContent = [...charSplitter.segment(_ndta.value)].length;
		if (e.key === "Escape") {// escape
			e.preventDefault();
			_ndta.value = (typeof catalog[notepadIdLocal]["npdesc"] !== 'undefined') ? catalog[notepadIdLocal]["npdesc"] : "";
			resizeDesc();
			_ndta.blur();
		}
	});
	_ndta.addEventListener('focusin', function() {
		_ndChar.textContent = [...charSplitter.segment(_ndta.value)].length;
		_ndLabel.classList.add("show");
		if (typeof quickAddFocusOut !== 'undefined') {
			clearTimeout(quickAddFocusOut);
			quickAddFocusOut = void 0;
		} else {
			stickyButtonsToggle("hide");
		}
	});
	_ndta.addEventListener('focusout', function() {
		_ndLabel.classList.remove("show");
		stickyButtonsToggle("show");
		changeNotepadDesc();
	});
	_ndta.addEventListener("paste", function(e) {
		if (clipboardAccess) {
			e.preventDefault();
			navigator.clipboard.readText().then(function(clipText) {
				let clipboard = clipText;
				let originalCount = [...charSplitter.segment(_ndta.value)].length;
				let pasteCount = [...charSplitter.segment(clipText)].length;
				if ((originalCount + pasteCount) > npdescMaxChar) {
					let clipboardMax = npdescMaxChar - originalCount;
					clipboard = [...charSplitter.segment(clipText)].slice(0, clipboardMax).map(function(s){return s.segment;}).join('');
				}
				_ndta.setRangeText(clipboard, _ndta.selectionStart, _ndta.selectionEnd, 'end');
				resizeDesc();
			});
		}
	});
}

//** NOTES **//

// create the edit note dialog
function buildEdit(domID) {
	// variables, objects, arrays
	npScroll = window.scrollY;// remember notepad scroll position, for when we return to it
	let ntColor, ntText, ntChecked;
	editDomId = domID;// store for saveNote() and deleteNoteOnEdit()
	if (typeof domID === 'undefined') {// are we pulling up an existing note or a blank new note?
		ntText = "";
		ntColor = 0;
		ntChecked = 0;
	} else {
		let thisLocalId = Number(document.querySelector(domID).getAttribute('data-local-id'));
		ntColor = notepads[notepadIdLocal][thisLocalId]["color"];
		ntText = notepads[notepadIdLocal][thisLocalId]["text"];
		ntChecked = Number(notepads[notepadIdLocal][thisLocalId]["isChecked"]) ? 1 : 0;
	}
	let editContent = [
		'<div id="color-selector-wrapper">',
		'	<div id="edit-color-wrapper">',
		`		<button type="button" class="button circle color-selector" id="edit-color-selector" aria-label="${locale.notepad.change_color}" title="${locale.notepad.change_color}">${icon('palette')}</button>`,
		`		<div class="h3">${locale.edit.pick}</div>`,
		'	</div>',
		'	<div id="edit-check-wrapper">',
		`		<div class="h3" aria-hidden="true">${locale.notepad.check}</div>`,
		`		<button type="button" class="button empty checkbox" id="edit-check" role="checkbox" aria-checked="${ntChecked ? 'true' : 'false'}" aria-label="${locale.notepad.check}" title="${locale.notepad.check}" onclick="editCheckToggle();">${icon('box')}${icon('box-checked')}</button>`,
		'	</div>',
		'</div>',
		'<form>',
		`	<textarea id="note-text" data-is-checked="${ntChecked}" placeholder="${locale.edit.placeholder}" style="background-color: var(--color-${ntColor})"></textarea>`,
		'	<div id="note-edit-btns">',
		'		<div>',
		`			<button type="submit" class="button color green responsive" aria-label="${locale.general.save}" onclick="saveNote();">`,
		`				${icon('check')}<span> ${locale.general.save}</span>`,
		'			</button>',
		`			<button type="button" class="button responsive" aria-label="${locale.general.cancel}" onclick="returnToNotepad(npScroll);">`,
		`				${icon('arrow-left')}<span> ${locale.general.cancel}</span>`,
		'			</button>',
		'		</div>',
		'		<div>',
		`			<button type="button" class="button color red responsive" aria-label="${locale.general.delete}" onclick="deleteNoteOnEdit();">`,
		`				${icon('trash')}<span> ${locale.general.delete}</span>`,
		'			</button>',
		'		</div>',
		'	</div>',
		'</form>'
	].join("\n");
	document.getElementById('edit').insertAdjacentHTML('beforeend', editContent);
	let _editEl = document.getElementById('edit-color-selector');
	_pp.set(_editEl, { colorId: ntColor, opts: { change: function(colorId) { document.getElementById('note-text').style.backgroundColor = `var(--color-${colorId})`; } }, open: false, onDocClick: null });
	document.getElementById('note-text').value = ntText;// set note text
	if (typeof quickAddFocusOut !== 'undefined') {
		clearTimeout(quickAddFocusOut);
		quickAddFocusOut = void 0;
	} else {
		stickyButtonsToggle("hide");
	}
	anim('#notepad', [
		{ opacity: 1, transform: 'translateX(0%)' },
		{ opacity: 0, transform: 'translateX(-50%)' }
	], { duration: speed, easing: ease.inOutQuad, onDone: function() {
		removeAllToolOverlays();// if any options overlays were visible back in the notepad we've now left, turn them off now
		document.getElementById('notepad').classList.remove('active-loc'); document.getElementById('notepad').removeAttribute('style');
		document.getElementById('edit').classList.add('active-loc');
		window.scrollTo(0, 0);
		updateState("edit", "jump");
		let noteText = document.getElementById('note-text');
		noteText.scrollTop = noteText.scrollHeight - noteText.clientHeight;// scroll note bottom
		anim('#edit', [
			{ opacity: 0, transform: 'translateX(50%)' },
			{ opacity: 1, transform: 'translateX(0%)' }
		], { duration: speed, easing: ease.inOutQuad, onDone: function() {
			noteText.focus();// focus note
			let inputLength = noteText.value.length;
			noteText.setSelectionRange(inputLength, inputLength);// set caret to note end
			noteText.scrollTop = noteText.scrollHeight - noteText.clientHeight;// scroll note bottom again, because, Safari
		} });
	} });
}

// toggle the checked state on the edit screen (applied to the note on save)
function editCheckToggle() {
	let _btn = document.getElementById('edit-check');
	let toCheck = _btn.getAttribute('aria-checked') !== 'true';
	_btn.setAttribute('aria-checked', toCheck ? 'true' : 'false');
	document.getElementById('note-text').setAttribute('data-is-checked', toCheck ? 1 : 0);
}

// save a note
function saveNote() {
	let domID = editDomId;
	// conditions for early bailing
	let _noteText = document.getElementById('note-text');
	if (_noteText.value == "") {
		popupMsg(locale.popup.empty, "red");
		return;
	}
	// variables, objects, arrays; visual updates
	let tsAction = getUnixTimestampMS();
	let thisColorId = _ppGet(document.getElementById('edit-color-selector'));
	let thisText = _noteText.value;
	let thisChecked = document.getElementById('edit-check').getAttribute('aria-checked') === 'true' ? 1 : 0;
	let thisLocalId;
	if (typeof domID === 'undefined') {// create new note
		thisLocalId = newLocalId();
		domID = `#${notePrefix}${thisLocalId}`;
		editDomId = domID;// update so async callback can reference the new row
		let newNote = rowBuilder(thisLocalId, 0, thisColorId, thisChecked, thisText);
		let maxOrg = 0;
		for (let n in notepads[notepadIdLocal]) { if (notepads[notepadIdLocal][n]["org"] > maxOrg) maxOrg = notepads[notepadIdLocal][n]["org"]; }
		notepads[notepadIdLocal][thisLocalId] = { "idRemote": 0, "org": maxOrg+1, "color": thisColorId, "isChecked": thisChecked, "text": thisText, "lastEdit": Math.floor(tsAction/1000), "cid": newCid() };
		if (!document.getElementById('notepad-table')) notepadRoot("create");
		document.getElementById('notepad-body').insertAdjacentHTML('afterbegin', newNote);
		setCheckAllState();
		returnToNotepad(undefined, domID);//it's a new note: don't specify previous scroll position (scroll to top)
		recordNoteChanges(notepadIdLocal, [{ idLocal: thisLocalId, kind: 'create' }]);
	} else {// edit existing note
		thisLocalId = Number(document.querySelector(domID).getAttribute('data-local-id'));
		notepads[notepadIdLocal][thisLocalId]["color"] = thisColorId;
		notepads[notepadIdLocal][thisLocalId]["text"] = thisText;
		notepads[notepadIdLocal][thisLocalId]["isChecked"] = thisChecked;
		notepads[notepadIdLocal][thisLocalId]["lastEdit"] = Math.floor(tsAction/1000);
		document.querySelector(domID).setAttribute('data-color', thisColorId);
		document.querySelector(domID).setAttribute('data-is-checked', thisChecked);
		setCheckAllState();
		_ppSet(document.querySelector(`${domID} .color-selector`), thisColorId);
		fillNoteText("append", domID, thisText);
		returnToNotepad(npScroll, domID);
		recordNoteChanges(notepadIdLocal, [{ idLocal: thisLocalId, kind: 'update', fields: ['text', 'color', 'checked'] }]);
	}
}

// quick add a note from the notepad page
function quickAdd() {
	// conditions for early bailing
	let _qai = document.getElementById('quick-add-input');
	if (_qai.value == "") {
		popupMsg(locale.popup.empty, "red");
		return;
	}
	// variables, objects, arrays
	let thisLocalId = newLocalId();
	let tsAction = getUnixTimestampMS();
	let domID = `#${notePrefix}${thisLocalId}`;
	let quickAddText = _qai.value;
	let newNote = rowBuilder(thisLocalId, 0, 0, 0, quickAddText);
	let maxOrg = 0;
	for (let n in notepads[notepadIdLocal]) { if (notepads[notepadIdLocal][n]["org"] > maxOrg) maxOrg = notepads[notepadIdLocal][n]["org"]; }
	notepads[notepadIdLocal][thisLocalId] = { "idRemote": 0, "org": maxOrg+1, "color": 0, "isChecked": 0, "text": quickAddText, "lastEdit": Math.floor(tsAction/1000), "cid": newCid() };
	// visual updates
	if (!document.getElementById('notepad-table')) notepadRoot("create");
	document.getElementById('notepad-body').insertAdjacentHTML('afterbegin', newNote);
	setCheckAllState();
	linkifyInit(domID);
	_qai.addEventListener('blur', function() {// a long, crazy method of focusing out and in again, so as to reset any mobile keyboard autocompletes
		const quickAddInput = _qai;
		const quickAddLoc = document.querySelector('#quick-add > form');
		const fakeInput = document.createElement('input');// create invisible dummy input to receive the focus
		fakeInput.setAttribute('type', 'text');
		fakeInput.style.position = 'absolute';
		fakeInput.style.opacity = 0;
		fakeInput.style.height = 0;
		fakeInput.style.fontSize = '16px';// disable auto zoom
		quickAddLoc.prepend(fakeInput);
		fakeInput.focus();// focus so that subsequent async focus will work
		setTimeout(() => {
			quickAddInput.focus();// now we can focus back on this input
			fakeInput.remove();// and cleanup
		}, 100);
	}, { once: true });
	_qai.value = ""; _qai.blur();
	document.getElementById('quick-add-button').classList.add('disabled');
	recordNoteChanges(notepadIdLocal, [{ idLocal: thisLocalId, kind: 'create' }]);
}

// delete a note
// WebKit (Safari and every iOS browser) can fail to paint a scale animation on an element that clips its own content
// (note rows have overflow: hidden): the row vanishes instead of shrinking (WebKit bug 290389). It showed up in the
// installed iOS app on a long notepad. Giving the row its own compositing layer and a stacking context first, as the
// working move-up/down animations' row clones effectively have, avoids that path.
function layerForScale(el) {
	el.style.willChange = 'transform';
	el.style.zIndex = '1';
}

function deleteNote(domID) {
	// variables, objects, arrays
	let thisLocalId = Number(document.querySelector(domID).getAttribute('data-local-id'));
	let ref = noteRef(notepads[notepadIdLocal][thisLocalId]);
	delete notepads[notepadIdLocal][thisLocalId];
	// visual updates
	let _row = document.querySelector(domID);
	layerForScale(_row);
	anim(_row, [
		{ transform: 'translateZ(0) scale(1)' },
		{ transform: 'translateZ(0) scale(0)' }
	], { duration: speed, easing: ease.outSine, onDone: function() {
		_ppClear(_row.querySelector('.color-selector'));
		_row.remove();
		if (document.querySelectorAll('#notepad-body > div').length == 0) notepadRoot("destroy");
		setCheckAllState();
	} });
	recordNoteChanges(notepadIdLocal, [{ idLocal: thisLocalId, kind: 'delete', ref: ref }]);
}

// confirm before deleting a note from the desktop row buttons
function deleteNoteModal(domID) {
	let thisLocalId = Number(document.querySelector(domID).getAttribute('data-local-id'));
	let firstLine = String(notepads[notepadIdLocal][thisLocalId]["text"]).split("\n").map(function(l) { return l.trim(); }).find(function(l) { return l !== ""; }) || "";
	let excerpt = (Array.from(firstLine).length > 80) ? Array.from(firstLine).slice(0, 80).join("").trimEnd() + "…" : firstLine;
	let modalContent = [
		icon('close', '', `id="modal-close" role="button" aria-label="${locale.general.close}" onclick="modalToggle('off');"`, locale.general.close),
		'<div class="row modal-window-wrapper-top">',
		`	<p>${locale.modal.delete_note}</p>`,
		`	<p class="modal-note-excerpt">${escapeHtml(excerpt)}</p>`,
		'</div>',
		'<div class="row modal-window-wrapper-bottom">',
		`	<button type="button" class="color red button large" aria-label="${locale.general.yes}" onclick="modalToggle('off'); deleteNote('${domID}');">${locale.general.yes}</button>`,
		`	<button type="button" class="color green button large" aria-label="${locale.general.no}" onclick="modalToggle('off');">${locale.general.no}</button>`,
		'</div>'
	].join("\n");
	document.getElementById('modal-window').innerHTML = modalContent;
	modalToggle("on");
}

// delete option on the edit page
function deleteNoteOnEdit() {
	let domID = editDomId;
	// conditions for early bailing
	if (typeof domID === 'undefined') {
		returnToNotepad(npScroll);
		return;
	}
	// variables, objects, arrays
	let thisLocalId = Number(document.querySelector(domID).getAttribute('data-local-id'));
	let ref = noteRef(notepads[notepadIdLocal][thisLocalId]);
	delete notepads[notepadIdLocal][thisLocalId];
	// visual updates
	_ppClear(document.querySelector(`${domID} .color-selector`));
	document.querySelector(domID).remove();
	if (document.querySelectorAll('#notepad-body > div').length == 0) notepadRoot("destroy");
	setCheckAllState();
	returnToNotepad(npScroll);
	recordNoteChanges(notepadIdLocal, [{ idLocal: thisLocalId, kind: 'delete', ref: ref }]);
}

// delete all notes from the currently opened notepad
function deleteAllNotes() {
	modalToggle("off");
	// conditions for early bailing
	if (!document.getElementById('notepad-table')) return;
	// variables, objects, arrays: delete every note this device shows
	let changes = Object.keys(notepads[notepadIdLocal]).map(function(n) {
		return { idLocal: Number(n), kind: 'delete', ref: noteRef(notepads[notepadIdLocal][n]) };
	});
	notepads[notepadIdLocal] = {};
	// visual updates
	document.querySelectorAll('#notepad-body > div').forEach(layerForScale);
	anim('#notepad-body > div', [
		{ transform: 'translateZ(0) scale(1)' },
		{ transform: 'translateZ(0) scale(0)' }
	], { duration: speed, easing: ease.outSine, onDone: function() {
		notepadRoot("destroy");
	} });
	recordNoteChanges(notepadIdLocal, changes);
}

// display delete all modal
function deleteAllModal() {
	let modalContent = [
		icon('close', '', `id="modal-close" role="button" aria-label="${locale.general.close}" onclick="modalToggle('off');"`, locale.general.close),
		'<div class="row modal-window-wrapper-top">',
		`	<p>${locale.modal.delete_all}</p>`,
		'</div>',
		'<div class="row modal-window-wrapper-bottom">',
		`	<button type="button" class="color red button large" aria-label="${locale.general.yes}" onclick="deleteAllNotes();">${locale.general.yes}</button>`,
		`	<button type="button" class="color green button large" aria-label="${locale.general.no}" onclick="modalToggle('off');">${locale.general.no}</button>`,
		'</div>'
	].join("\n");
	document.getElementById('modal-window').innerHTML = modalContent;
	modalToggle("on");
}

// display the API modal
function apiModal() {
	let apiURL = `/json/${catalog[notepadIdLocal]["nphash"]}`;
	let apiURLFull = `${window.location.origin}/json/${catalog[notepadIdLocal]["nphash"]}`;
	let modalContent = [
		icon('close', '', `id="modal-close" role="button" aria-label="${locale.general.close}" onclick="modalToggle('off');"`, locale.general.close),
		'<div class="row modal-window-wrapper-top">',
		`	<p class="bold">${locale.modal.api.prompt}</p>`,
		`	<p>${locale.modal.api.prompt_detail}</p>`,
		`	<p>${icon('link')} <a id="api-modal-link" href="${apiURL}" target="_blank">${apiURLFull}</a></p>`,
		'</div>',
		'<div class="row modal-window-wrapper-bottom">',
		`	<button type="button" class="button large" aria-label="${locale.general.close}" onclick="modalToggle('off');">${locale.general.close}</button>`,
		'</div>'
	].join("\n");
	document.getElementById('modal-window').innerHTML = modalContent;
	modalToggle("on");
}

// shuffle the note order around
function reorderEntry() {
	// the top row gets the highest org; only notes whose position actually changed are sent
	let tsAction = getUnixTimestampMS();
	let ids = Array.from(document.querySelectorAll('#notepad-body .note-row')).map(function(el) { return Number(el.getAttribute('data-local-id')); });
	let changes = [];
	ids.forEach(function(n, c) {
		let org = ids.length - c;
		let rec = notepads[notepadIdLocal][n];
		if (rec["org"] !== org) {
			rec["org"] = org;
			rec["lastEdit"] = Math.floor(tsAction/1000);
			changes.push({ idLocal: n, kind: 'update', fields: ['org'] });
		}
	});
	if (changes.length) recordNoteChanges(notepadIdLocal, changes);
}

// re-sort the present notepad's notes by a variety of methods
function noteSort(sortorder) {
	let _nb = document.getElementById('notepad-body');
	let _rows = Array.from(document.querySelectorAll('.note-row'));
	switch (sortorder) {
		case "az":
			_rows.sort(function(a, b) {
				return a.querySelector(".note-full").textContent.toLowerCase() < b.querySelector(".note-full").textContent.toLowerCase() ? -1 : 1;
			});
			break;
		case "za":
			_rows.sort(function(a, b) {
				return a.querySelector(".note-full").textContent.toLowerCase() < b.querySelector(".note-full").textContent.toLowerCase() ? 1 : -1;
			});
			break;
		case "color":
			_rows.sort(function(a, b) {
				return a.getAttribute("data-color") > b.getAttribute("data-color") ? 1 : -1;
			});
			break;
		case "checked":
			_rows.sort(function(a, b) {
				return a.getAttribute("data-is-checked") < b.getAttribute("data-is-checked") ? 1 : -1;
			});
			break;
		case "unchecked":
			_rows.sort(function(a, b) {
				return a.getAttribute("data-is-checked") > b.getAttribute("data-is-checked") ? 1 : -1;
			});
			break;
	}
	_rows.forEach(function(row) { _nb.appendChild(row); });
	modalToggle("off");
	reorderEntry();
}

// display sort modal
function sortModal() {
	let modalContent = [
		icon('close', '', `id="modal-close" role="button" aria-label="${locale.general.close}" onclick="modalToggle('off');"`, locale.general.close),
		'<div class="row modal-window-wrapper-top">',
		`	<p>${locale.modal.sort}</p>`,
		`	<button type="button" class="color red button large" aria-label="${locale.notepad.sort_az}" onclick="noteSort('az');">${icon('sort-az')} ${locale.notepad.sort_az}</button>`,
		`	<button type="button" class="color orange button large" aria-label="${locale.notepad.sort_za}" onclick="noteSort('za');">${icon('sort-za')} ${locale.notepad.sort_za}</button>`,
		`	<button type="button" class="color yellow button large" aria-label="${locale.notepad.sort_color}" onclick="noteSort('color');">${icon('palette')} ${locale.notepad.sort_color}</button>`,
		'	<div class="spacer0"></div>',
		`	<button type="button" class="color cyan button large" aria-label="${locale.notepad.sort_checked}" onclick="noteSort('checked');">${icon('box-checked')} ${locale.notepad.sort_checked}</button>`,
		`	<button type="button" class="color blue button large" aria-label="${locale.notepad.sort_unchecked}" onclick="noteSort('unchecked');">${icon('box')} ${locale.notepad.sort_unchecked}</button>`,
		'</div>',
		'<div class="row modal-window-wrapper-bottom">',
		`	<button type="button" class="button large" aria-label="${locale.general.cancel}" onclick="modalToggle('off');">${locale.general.cancel}</button>`,
		'</div>'
	].join("\n");
	document.getElementById('modal-window').innerHTML = modalContent;
	modalToggle("on");
}

// move notes up and down
function moveUp(domID) {
	let targetRow = document.querySelector(domID);
	let prevRow = targetRow.previousElementSibling;
	if (!prevRow) return;
	removeAllToolOverlays();
	let prevClone = prevRow.cloneNode(true);
	prevClone.id = 'prev-clone';
	prevClone.style.zIndex = 999;
	prevClone.style.position = 'relative';
	prevRow.parentNode.insertBefore(prevClone, prevRow);
	prevRow.style.display = 'none';
	let targetClone = targetRow.cloneNode(true);
	targetClone.id = 'target-clone';
	targetClone.style.zIndex = 1000;
	targetClone.style.position = 'relative';
	targetRow.parentNode.insertBefore(targetClone, targetRow);
	targetRow.style.display = 'none';
	anim(prevClone, [
		{ transform: 'translateY(0px)' },
		{ transform: `translateY(${targetClone.clientHeight}px)` }
	], { duration: speed, easing: ease.inOutSine });
	anim(targetClone, [
		{ transform: 'translateY(0px)' },
		{ transform: `translateY(-${prevClone.clientHeight}px)` }
	], { duration: speed, easing: ease.inOutSine, onDone: function() {
		prevClone.remove();
		targetClone.remove();
		prevRow.parentNode.insertBefore(targetRow, prevRow);
		prevRow.style.display = '';
		targetRow.style.display = '';
		reorderEntry();
	} });
}

function moveDown(domID) {
	let targetRow = document.querySelector(domID);
	let nextRow = targetRow.nextElementSibling;
	if (!nextRow) return;
	removeAllToolOverlays();
	let nextClone = nextRow.cloneNode(true);
	nextClone.id = 'next-clone';
	nextClone.style.zIndex = 999;
	nextClone.style.position = 'relative';
	nextRow.parentNode.insertBefore(nextClone, nextRow);
	nextRow.style.display = 'none';
	let targetClone = targetRow.cloneNode(true);
	targetClone.id = 'target-clone';
	targetClone.style.zIndex = 1000;
	targetClone.style.position = 'relative';
	targetRow.parentNode.insertBefore(targetClone, targetRow);
	targetRow.style.display = 'none';
	anim(nextClone, [
		{ transform: 'translateY(0px)' },
		{ transform: `translateY(-${targetClone.clientHeight}px)` }
	], { duration: speed, easing: ease.inOutSine });
	anim(targetClone, [
		{ transform: 'translateY(0px)' },
		{ transform: `translateY(${nextClone.clientHeight}px)` }
	], { duration: speed, easing: ease.inOutSine, onDone: function() {
		nextClone.remove();
		targetClone.remove();
		nextRow.parentNode.insertBefore(targetRow, nextRow.nextElementSibling);
		nextRow.style.display = '';
		targetRow.style.display = '';
		reorderEntry();
	} });
}

// change a note color
function changeColor(domID, colorId) {
	// variables, objects, arrays
	let tsAction = getUnixTimestampMS();
	let thisLocalId = Number(document.querySelector(domID).getAttribute('data-local-id'));
	notepads[notepadIdLocal][thisLocalId]["color"] = colorId;
	notepads[notepadIdLocal][thisLocalId]["lastEdit"] = Math.floor(tsAction/1000);
	// visual updates
	document.querySelector(domID).setAttribute('data-color', colorId);
	_ppSet(document.querySelector(`${domID} .color-selector`), colorId);
	if (document.querySelector(`${domID} .col-4`).classList.contains('tools-disp')) {
		document.querySelectorAll(`${domID} .tools-disp`).forEach(function(el) { el.classList.remove('tools-disp'); });
		document.querySelectorAll(`${domID} .expand-button .icon`).forEach(function(el) { iconSet(el, 'dots-h'); });
		_ppClear(document.querySelector(`${domID} .col-4 .color-selector`));
	}
	recordNoteChanges(notepadIdLocal, [{ idLocal: thisLocalId, kind: 'update', fields: ['color'] }]);
}

// change all note colors for the current notepad
function changeAllColors(colorId) {
	// variables, objects, arrays
	let tsAction = getUnixTimestampMS();
	for (let n in notepads[notepadIdLocal]) {
		notepads[notepadIdLocal][n]["color"] = colorId;
		notepads[notepadIdLocal][n]["lastEdit"] = Math.floor(tsAction/1000);
	}
	// visual updates
	document.querySelectorAll('#notepad-body > div').forEach(function(el) { el.setAttribute('data-color', colorId); });
	document.querySelectorAll('#notepad-body .color-selector').forEach(function(el) { _ppSet(el, colorId); });
	recordNoteChanges(notepadIdLocal, Object.keys(notepads[notepadIdLocal]).map(function(n) { return { idLocal: Number(n), kind: 'update', fields: ['color'] }; }));
}

// check or uncheck the checkbox
function checkBox(domID) {
	// variables, objects, arrays; visual updates
	let toCheck = false;
	if (document.querySelector(domID).getAttribute('data-is-checked') == 0) toCheck = true;
	document.querySelector(domID).setAttribute('data-is-checked', toCheck ? 1 : 0);
	setCheckAllState();
	let tsAction = getUnixTimestampMS();
	let thisLocalId = Number(document.querySelector(domID).getAttribute('data-local-id'));
	notepads[notepadIdLocal][thisLocalId]["isChecked"] = toCheck ? 1 : 0;
	notepads[notepadIdLocal][thisLocalId]["lastEdit"] = Math.floor(tsAction/1000);
	recordNoteChanges(notepadIdLocal, [{ idLocal: thisLocalId, kind: 'update', fields: ['checked'] }]);
}

// check or uncheck all the checkboxes
function checkAllBox() {
	// visual updates
	let checkState;
	if (document.querySelector('#notepad-header .checkbox').getAttribute('data-check-state') == 1) {
		// uncheck all
		document.querySelectorAll('#notepad-body > div').forEach(function(el) { el.setAttribute('data-is-checked', 0); });
		document.querySelector('#notepad-header .checkbox').setAttribute('data-check-state', 0);
		checkState = false;
	} else {
		// check all
		document.querySelectorAll('#notepad-body > div').forEach(function(el) { el.setAttribute('data-is-checked', 1); });
		document.querySelector('#notepad-header .checkbox').setAttribute('data-check-state', 1);
		checkState = true;
	}
	// variables, objects, arrays
	let tsAction = getUnixTimestampMS();
	for (let n in notepads[notepadIdLocal]) {
		notepads[notepadIdLocal][n]["isChecked"] = checkState ? 1 : 0;
		notepads[notepadIdLocal][n]["lastEdit"] = Math.floor(tsAction/1000);
	}
	recordNoteChanges(notepadIdLocal, Object.keys(notepads[notepadIdLocal]).map(function(n) { return { idLocal: Number(n), kind: 'update', fields: ['checked'] }; }));
}

// return (and optionally append) the note DOM elements on a specified note
function fillNoteText(resultAction, thisId, thisNote) {
	// one copy of the text; CSS folds long notes at noteLines lines (see notesMeasure)
	let noteContent = `<span class="note-full">${escapeHtml(thisNote)}</span>`;
	if (resultAction== "append") { let _noteEl = document.querySelector(`${thisId} .note`); if (_noteEl) { _noteEl.innerHTML = ''; _noteEl.insertAdjacentHTML('beforeend', noteContent); } }
	return noteContent;
}

// build the notepad rows (notes)
function rowBuilder(thisLocalId, thisRemoteId, thisColor, thisChecked, thisNote) {
	let inputDomId = notePrefix + thisLocalId;
	let inputRemoteId = ((thisRemoteId == 0) || (thisRemoteId == "") || (thisRemoteId == null) || (typeof thisRemoteId === 'undefined')) ? "" : thisRemoteId;
	let noteContent = fillNoteText("return", `#${inputDomId}`, thisNote);
	let desktopTools = (window.innerWidth < desktopWidth) ? false : true;
	let thisRow = [
		`<div id="${inputDomId}" class="note-row" data-local-id="${thisLocalId}" data-remote-id="${inputRemoteId}" data-color="${thisColor}" data-is-checked="${thisChecked}">`,
		'	<div class="col-1">',
		`		<button type="button" class="button circle move-up-button" aria-label="${locale.notepad.moveup}" title="${locale.notepad.moveup}">${icon('arrow-up')}</button>`,
		`		<button type="button" class="button circle move-down-button" aria-label="${locale.notepad.movedown}" title="${locale.notepad.movedown}">${icon('arrow-down')}</button>`,
		'	</div>',
		'	<div class="col-2">',
		`		<button type="button" class="button circle expand-button" aria-label="${locale.notepad.options}" title="${locale.notepad.options}">${icon('dots-h')}</button>`,
		... desktopTools ? ['		<div class="note-tool-btns">'] : [],
		... desktopTools ? [`			<button type="button" class="button circle sort-button" aria-label="${locale.notepad.reorder}" title="${locale.notepad.reorder}">${icon('move')}</button>`] : [],
		... desktopTools ? [`			<button type="button" class="button circle delete-button" aria-label="${locale.general.delete}" title="${locale.general.delete}">${icon('trash')}</button>`] : [],
		... desktopTools ? [`			<button type="button" class="button circle edit-button" aria-label="${locale.notepad.edit}" title="${locale.notepad.edit}">${icon('pencil')}</button>`] : [],
		... desktopTools ? [`			<button type="button" class="button circle color-selector" aria-label="${locale.notepad.change_color}" title="${locale.notepad.change_color}">${icon('palette')}</button>`] : [],
		... desktopTools ? ['		</div>'] : [],
		'	</div>',
		'	<div class="col-3">',
		`		<button type="button" class="button empty checkbox" aria-label="${locale.notepad.check}" title="${locale.notepad.check}">${icon('box')}${icon('box-checked')}</button>`,
		'	</div>',
		'	<div class="col-4">',
		`		<div class="note break-word">${noteContent}</div>`,
		`		<button type="button" class="note-more" aria-expanded="false"><span class="note-more-label">${locale.notepad.note_more} ${icon('caret-down')}</span><span class="note-less-label">${locale.notepad.note_less} ${icon('caret-up')}</span></button>`,
		'	</div>',
		... clipboardAccess ? [`	<button class="copy-button" aria-label="${locale.notepad.note_copy}" title="${locale.notepad.note_copy}">${icon('copy')}</button>`] : [],
		'</div>'
	].join("\n");
	return thisRow;
}

// Which notes run past noteLines lines? Marks them .note-long (shows the More link and the fade). Runs whenever the
// notepad's content or the window size changes. All reads happen before any writes, so it lays out the page once.
let _notesMeasureQueued = false;
function notesMeasureSoon() {
	if (_notesMeasureQueued) return;
	_notesMeasureQueued = true;
	requestAnimationFrame(function() { _notesMeasureQueued = false; notesMeasure(); });
}
function notesMeasure() {
	// only while the notepad is on screen: a hidden notepad (behind the edit page, or still sliding in) measures every note
	// as zero lines and would fold the open ones; the ResizeObserver on #notepad measures again once it shows
	let _body = document.getElementById('notepad-body');
	if (!_body) { expandAllButtonUpdate(); return; }// no notes at all (empty notepad, or after Delete all): nothing to expand
	if (_body.getClientRects().length == 0) return;
	let notes = Array.from(document.querySelectorAll('#notepad-body .note')).filter(function(n) {
		let span = n.querySelector('.note-full');
		return span && !_anims.has(span);// leave a note that is mid-animation alone
	});
	// Never change the page's layout while measuring: folding an open note, even for an instant, makes the page shorter,
	// and iOS WebKit then pulls the scroll position up (at the bottom of the page this looped into a bouncing "wall").
	// Folded notes are measured as they are; an open note is measured with a hidden, folded copy of its text, positioned
	// out of the page flow inside its own row.
	let probes = notes.map(function(n) {
		if (!n.classList.contains('note-open')) return null;
		let span = n.querySelector('.note-full');
		let probe = span.cloneNode(true);
		probe.removeAttribute('id');
		probe.setAttribute('aria-hidden', 'true');
		probe.classList.add('note-probe');
		probe.style.cssText = `position: absolute; visibility: hidden; pointer-events: none; left: 0; top: 0; width: ${span.getBoundingClientRect().width}px; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: ${noteLines}; line-clamp: ${noteLines}; overflow: hidden;`;
		n.appendChild(probe);
		return probe;
	});
	let long = notes.map(function(n, i) { let el = probes[i] || n.querySelector('.note-full'); return el.scrollHeight > el.clientHeight + 1; });
	probes.forEach(function(p) { if (p) p.remove(); });
	notes.forEach(function(n, i) {
		n.classList.toggle('note-long', long[i]);
		if (!long[i]) n.classList.remove('note-open');
		let btn = n.parentElement.querySelector('.note-more');
		if (btn) btn.setAttribute('aria-expanded', n.classList.contains('note-open'));
	});
	expandAllButtonUpdate();
}

// open or fold one long note
function noteToggle(domID) {
	let _note = document.querySelector(`${domID} .note`);
	let _span = _note.querySelector('.note-full');
	let opening = !_note.classList.contains('note-open');
	let h0 = _span.getBoundingClientRect().height;
	_note.classList.toggle('note-open', opening);
	let h1 = _span.getBoundingClientRect().height;
	_note.classList.add('note-open');// stay open while folding, so the text isn't cut before the box shrinks
	document.querySelector(`${domID} .note-more`).setAttribute('aria-expanded', opening);
	anim(_span, [{ height: `${h0}px`, overflow: 'hidden' }, { height: `${h1}px`, overflow: 'hidden' }], { duration: 200, easing: 'ease-out', onDone: function() {
		_note.classList.toggle('note-open', opening);
		if (!opening) {// folding from the bottom of a long note: bring its top back into view
			let top = document.querySelector(domID).getBoundingClientRect().top;
			let headerH = document.getElementById('header').offsetHeight;
			if (top < headerH) window.scrollBy(0, top - headerH - 10);
		}
		expandAllButtonUpdate();
	} });
}

// open or fold every long note, keeping the note at the top of the screen where it is
function notesExpandAll() {
	let notes = Array.from(document.querySelectorAll('#notepad-body .note.note-long'));
	if (!notes.length) return;
	let opening = notes.some(function(n) { return !n.classList.contains('note-open'); });
	let headerH = document.getElementById('header').offsetHeight;
	let rows = Array.from(document.querySelectorAll('#notepad-body .note-row'));
	// the row cut by the header (partly scrolled past), and the first row that starts on screen
	let cut = rows.find(function(r) { let b = r.getBoundingClientRect(); return (b.top < headerH) && (b.bottom > headerH); });
	let anchor = rows.find(function(r) { return r.getBoundingClientRect().top >= headerH; });
	// folding a note they were reading mid-way (it fills at least a third of the screen, not just a sliver under the
	// header): keep that note in view, showing its top
	let reading = (!opening) && cut && cut.querySelector('.note.note-open') && ((cut.getBoundingClientRect().bottom - headerH) >= (window.innerHeight - headerH) / 3);
	if (reading || !anchor) anchor = cut;
	let before = anchor ? anchor.getBoundingClientRect().top : 0;
	notes.forEach(function(n) {
		animStop(n.querySelector('.note-full'));
		n.classList.toggle('note-open', opening);
		let btn = n.parentElement.querySelector('.note-more');
		if (btn) btn.setAttribute('aria-expanded', opening);
	});
	if (anchor) {
		let after = anchor.getBoundingClientRect().top;
		if (reading) window.scrollBy(0, after - headerH - 10);// its top, just under the header
		else window.scrollBy(0, after - before);// notes above it grew or shrank off-screen: put it back where it was
	}
	expandAllButtonUpdate();
}

// the Expand all / Collapse all buttons (top row and floating copy): greyed out without long notes, and say what they will do
function expandAllButtonUpdate() {
	let notes = Array.from(document.querySelectorAll('#notepad-body .note.note-long'));
	let opening = (notes.length == 0) || notes.some(function(n) { return !n.classList.contains('note-open'); });
	let label = opening ? locale.notepad.expand_all : locale.notepad.collapse_all;
	['expand-all-button', 'sticky-expand-all'].forEach(function(id) {
		let _btn = document.getElementById(id);
		if (!_btn) return;
		_btn.classList.toggle('disabled', notes.length == 0);
		let _icon = _btn.querySelector('.icon-expand, .icon-collapse');
		if (_icon) iconSet(_icon, opening ? 'expand' : 'collapse', _icon.classList.contains('icon-stack-front') ? 'icon-stack-front' : '');
		_btn.setAttribute('aria-label', label);
		_btn.setAttribute('title', label);
		let _label = _btn.querySelector('.expand-all-label');
		if (_label && (_label.textContent !== ` ${label}`)) _label.textContent = ` ${label}`;// writing it unchanged still counts as a change, which re-triggers notesMeasure every frame
	});
}

// Linkify URLs in notes
function linkifyInit(whichtarget) {
	let target = (whichtarget == "all")
		? document.getElementById('notepad-body')
		: document.querySelector(`#notepad-body ${whichtarget}`);
	linkifyElement(target, { target: '_blank' });
	target.querySelectorAll('a').forEach(function(a) { a.setAttribute('rel', 'noopener noreferrer'); });
}

//** MODAL & UI **//

// lockdown or allow user control
function userControl(directive) {
	switch (directive) {
		case "lock":
		case "open":
			animToggle(document.getElementById('loading-overlay'), 'display', directive == "lock", { opacity: 0 }, { opacity: 0.5 }, { duration: 500, easing: 'ease-in-out' });
			break;
	}
}

// toggle the modal window on and off
// a lot of hack-y styling to accommodate a position: fixed, 100% height, no-scroll body -- which is necessary to prevent background scrolling on iOS
function modalToggle(op) {
	if ((op == "on") && (document.getElementById('modal').classList.contains('display'))) return;
	switch (op) {
		case "on":
			modalScroll = window.scrollY;
			let offsetY = `${modalScroll * (-1)}px`;
			let footerLocationCalc = window.innerHeight - document.getElementById('container').clientHeight - document.getElementById('header').clientHeight;
			let _footer = document.getElementById('footer');
			let footerHeight = _footer.clientHeight;
			let isIE11 = document.documentElement.classList.contains('ie11');
			document.addEventListener("keyup", modalEsc);
			document.body.classList.add('noscroll');
			document.body.style.top = offsetY;
			if (footerLocationCalc <= 110) {
				_footer.style.position = 'relative';
				_footer.style.marginTop = isIE11 ? '0' : `${footerHeight * -1}px`;
			}
			requestAnimationFrame(() => {
				document.getElementById('modal').classList.add('display');
				// Animate with the Web Animations API, not a CSS transition: on a notepad page, iOS Safari
				// skips the CSS transition outright (style jumps from start to end state in one frame).
				// An explicit animation always runs and is still compositor-accelerated.
				anim('#modal-window', [
					{ opacity: 0, transform: 'translateZ(0) translateY(30vh)' },
					{ opacity: 1, transform: 'translateZ(0) translateY(0)' }
				], { duration: speed, easing: 'ease-out' });
			});
			break;
		case "off":
			document.getElementById('modal').classList.remove('display');
			document.getElementById('modal-window').innerHTML = '';
			document.removeEventListener("keyup", modalEsc);
			modalForce = false;
			requestAnimationFrame(() => {
				let _footer = document.getElementById('footer');
				_footer.style.position = '';
				_footer.style.marginTop = '';
				document.body.classList.remove('noscroll');
				document.body.style.top = '';
				window.scrollTo(0, modalScroll);
			});
			break;
	}
}

// listen for ESC key when modal is active
function modalEsc(e) {
	if ((e.key === "Escape") && (document.getElementById('modal').classList.contains('display')) && (!modalForce)) {
		modalToggle("off");
	}
}

// produce an error message
function errorModal(errcode, manualtext) {
	let dialogTxt;
	switch (errcode) {
		case "timeout":   dialogTxt = locale.modal.error.timeout;       break;
		case 403:         dialogTxt = locale.modal.error.http_code_403; break;
		case 404:         dialogTxt = locale.modal.error.http_code_404; break;
		case 408:         dialogTxt = locale.modal.error.http_code_408; break;
		case 500:         dialogTxt = locale.modal.error.http_code_500; break;
		case "manual":
			if (typeof manualtext !== 'undefined') { dialogTxt = manualtext; break; }
		default:          dialogTxt = locale.modal.error.catchall;      break;
	}
	let modalContent = [
		icon('close', '', `id="modal-close" role="button" aria-label="${locale.general.close}" onclick="modalToggle('off');"`, locale.general.close),
		'<div class="row modal-window-wrapper-top">',
		`	<p>${dialogTxt}</p>`,
		'</div>',
		'<div class="row modal-window-wrapper-bottom">',
		`	<button type="button" class="button color green large" aria-label="${locale.general.continue}" onclick="modalToggle('off');">${locale.general.continue}</button>`,
		`	<button type="button" class="button color cyan large" aria-label="${locale.general.reload}" onclick="window.location.reload();">${locale.general.reload}</button>`,
		'</div>'
	].join("\n");
	document.getElementById('modal-window').innerHTML = modalContent;
	modalToggle("on");
	userControl("open");
	statusIndicator("error");
}

// set the state of the check all button
function setCheckAllState() {
	let noteAttrTotal = 0;
	let _nbDivs = document.querySelectorAll('#notepad-body > div');
	_nbDivs.forEach(function(el) {
		noteAttrTotal += Number(el.getAttribute('data-is-checked'));
	});
	let _chkAll = document.querySelector('#notepad-header .checkbox');
	if (noteAttrTotal == 0) {
		_chkAll.setAttribute('data-check-state', 0);
	} else if (noteAttrTotal == _nbDivs.length) {
		_chkAll.setAttribute('data-check-state', 1);
	} else {
		_chkAll.setAttribute('data-check-state', 2);
	}
}

// build the note tools overlay
function toolsToggle(domID) {
	let thisnote = document.querySelector(`${domID} .col-4`);
	let thisbtn = document.querySelector(`${domID} .expand-button .icon`);
	if (document.querySelector(`${domID} .col-4 .note-tool-btns`) !== null) {
		_ppClear(document.querySelector(`${domID} .col-4 .note-tool-btns .color-selector`));
		document.querySelector(`${domID} .col-4 .note-tool-btns`).remove();
	}
	if (!thisnote.classList.contains('tools-disp')) {// if currently off
		let toolsContent = [
			'<div class="note-tool-btns">',
			`	<button type="button" class="button circle color-selector" aria-label="${locale.notepad.change_color}" title="${locale.notepad.change_color}">${icon('palette')}</button>`,
			`	<button type="button" class="button circle edit-button" aria-label="${locale.notepad.edit}" title="${locale.notepad.edit}">${icon('pencil')}</button>`,
			`	<button type="button" class="button circle delete-button" aria-label="${locale.general.delete}" title="${locale.general.delete}">${icon('trash')}</button>`,
			'</div>'
		].join("\n");
		thisnote.insertAdjacentHTML('afterbegin', toolsContent);
	}
	if (thisnote.classList.toggle('tools-disp')) {
		// The buttons scale inside the note row, which clips its contents (overflow: hidden): WebKit can skip painting that
		// (see layerForScale). Give them a compositing layer only while they animate; a long notepad would otherwise keep
		// hundreds of layers alive.
		let btns = thisnote.querySelectorAll('.note-tool-btns button');
		btns.forEach(function(b) { b.style.willChange = 'transform'; });
		anim(btns, [{ transform: 'translateZ(0) scale(0)' }, { transform: 'translateZ(0) scale(1)' }], { duration: 200, onDone: function() {
			btns.forEach(function(b) { b.style.willChange = ''; });
		} });
	}
	iconSet(thisbtn, thisbtn.classList.contains('icon-dots-h') ? 'dots-v' : 'dots-h');
}

// remove all tool overlays
function removeAllToolOverlays() {
	document.querySelectorAll('#notepad-body .tools-disp').forEach(function(el) { el.classList.remove('tools-disp'); });
	document.querySelectorAll('#notepad-body .expand-button .icon').forEach(function(el) { iconSet(el, 'dots-h'); });
	document.querySelectorAll('#notepad-body .col-4 .color-selector').forEach(function(el) { _ppClear(el); });
}

// toggle the display of the notepad sticky buttons
function stickyButtonsToggle(showOrHide) {
	switch (showOrHide) {
		case "show":
		case "hide":
			animToggle(document.getElementById('sticky-buttons'), 'display', showOrHide == "show", { opacity: 0 }, { opacity: 1 }, { duration: speed });
			break;
	}
}

// toggle the display of the notepad expanded sticky buttons
function stickyExpandToggle() {
	let _sbe = document.getElementById('sticky-buttons-expand');
	let grow = [{ transform: 'scale(0)' }, { transform: 'scale(1)' }];
	if (!_sbe.classList.contains('display')) {
		anim('#sticky-toggle .icon-stack-front', [{ transform: 'rotate(0deg)' }, { transform: 'rotate(90deg)' }], { duration: speed, easing: ease.inOutSine, keep: true });
		_sbe.classList.add('display');
		anim('#sticky-top', grow, { duration: speed, easing: ease.inOutSine, keep: true });
		anim('#sticky-expand-all', grow, { duration: speed, delay: 100, easing: ease.inOutSine, keep: true });
		anim('#sticky-sort', grow, { duration: speed, delay: 200, easing: ease.inOutSine, keep: true });
		anim('#sticky-refresh', grow, { duration: speed, delay: 300, easing: ease.inOutSine, keep: true });
	} else {
		anim('#sticky-toggle .icon-stack-front', [{ transform: 'rotate(90deg)' }, { transform: 'rotate(0deg)' }], { duration: speed, easing: ease.inOutSine, keep: true });
		anim('#sticky-buttons-expand button', [grow[1], grow[0]], { duration: speed, easing: ease.inOutSine, keep: true, onDone: function() {
			_sbe.classList.remove('display');
		} });
	}
}

// make the notepad sticky expanded buttons available or not based on document scroll position
// show it if the document y scroll position > 500px
function dispStickyExpand() {
	let _sbeg = document.getElementById('sticky-buttons-expand-group');
	if (!_sbeg) return;
	if (window.scrollY > 500) {
		if (!animShown(_sbeg, 'display')) {
			document.getElementById('sticky-toggle').style.display = 'inline';
			animToggle(_sbeg, 'display', true, { opacity: 0 }, { opacity: 1 }, { duration: speed });
		}
	} else {
		if (animShown(_sbeg, 'display')) {
			animToggle(_sbeg, 'display', false, { opacity: 0 }, { opacity: 1 }, { duration: speed, onDone: function() {
				document.getElementById('sticky-toggle').style.display = '';
			} });
			if (document.getElementById('sticky-buttons-expand').classList.contains('display')) stickyExpandToggle();
		}
	}
}

// start & stop long touch copy animation on notes
function noteCopyAnimation(target, action) {
	switch (action) {
		case "start":
			document.querySelector(target).insertAdjacentHTML('beforeend', '<div class="circle-1"></div><div class="circle-2"></div><div class="circle-3"></div>');
			break;
		case "end":
			document.querySelectorAll('.circle-1, .circle-2, .circle-3').forEach(function(el) { el.remove(); });
			break;
		default:
			return;
			break;
	}
}

// display video modal
function videoModal() {
	let modalContent = [
		icon('close', '', `id="modal-close" role="button" aria-label="${locale.general.close}" onclick="modalToggle('off');"`, locale.general.close),
		'<div class="row video-row">',
		'	<div class="video-wrap">',
		'		<div class="video-container">',
		'			<iframe src="https://www.youtube.com/embed/rGf_xXftWbA?autoplay=1&rel=0" frameborder="0" allowfullscreen></iframe>',
		'		</div>',
		'	</div>',
		'</div>'
	].join("\n");
	document.getElementById('modal-window').innerHTML = modalContent;
	modalToggle("on");
}

//** SETTINGS & SYNC **//

// display the settings modal window
function settingsModal() {
	let langOptions = (typeof availableLangs !== 'undefined') ? Object.entries(availableLangs).sort(function(a, b) {
		if (a[0] === 'en-US') return -1;
		if (b[0] === 'en-US') return  1;
		return a[1].localeCompare(b[1]);
	}).map(function(entry) {
		return `<option value="${entry[0]}"${entry[0] === langCode ? ' selected' : ''}>${entry[1]}</option>`;
	}).join('') : `<option value="${langCode}" selected>${langCode}</option>`;
	let themeOptions = themeRegistry.map(function(theme) {
		return `<option value="${theme.id}"${theme.id === currentTheme ? ' selected' : ''}>${locale.themes[theme.key]}</option>`;
	}).join('');
	let modalContent = [
		icon('close', '', `id="modal-close" role="button" aria-label="${locale.general.close}" onclick="modalToggle('off');"`, locale.general.close),
		'<div class="row modal-window-wrapper-top">',
		`	<p class="bold">${locale.modal.settings.title}</p>`,
		`	<span class="settings-section-label">${locale.modal.settings.about}</span>`,
		'	<div class="spacer10"></div>',
		`	<span class="smaller"><span class="bold">${locale.modal.settings.app_version}: </span>${appVer}</span>`,
		'	<div class="spacer20"></div>',
		`	<span class="settings-section-label">${locale.modal.settings.appearance}</span>`,
		'	<div class="spacer10"></div>',
		`	<select id="settings-theme-select" class="settings-select" onchange="settingsSetTheme(parseInt(this.value));">${themeOptions}</select>`,
		'	<div class="spacer20"></div>',
		`	<span class="settings-section-label">${locale.modal.settings.language}</span>`,
		'	<div class="spacer10"></div>',
		`	<select id="settings-language-select" class="settings-select" onchange="settingsChangeLanguage(this.value);">${langOptions}</select>`,
		'	<div class="spacer20"></div>',
		... isInWebApp ? [
			`	<span class="settings-section-label">${locale.notepad.home}</span>`,
			'	<div class="spacer10"></div>',
			`	<button type="button" id="settings-recent-toggle" class="settings-toggle" role="switch" aria-checked="${showRecent}" onclick="settingsToggleRecent();">${icon(showRecent ? 'toggle-on' : 'toggle-off')}<span>${locale.modal.settings.show_recent}</span></button>`,
			'	<div class="spacer20"></div>'
		] : [],
		`	<span class="settings-section-label">${locale.modal.settings.data}</span>`,
		'	<div class="spacer10"></div>',
		`	<p class="smaller">${locale.modal.settings.data_detail}</p>`,
		`	<button type="button" class="button color red large" onclick="idbEmpty().then(function() { window.location.replace(window.location.href+'?override=1'); });">${locale.modal.settings.purge_idb}</button>`,
		'</div>',
		'<div class="row modal-window-wrapper-bottom">',
		`	<button type="button" class="button large" onclick="modalToggle('off');">${locale.general.close}</button>`,
		'</div>'
	].join("\n");
	document.getElementById('modal-window').innerHTML = modalContent;
	modalToggle("on");
}

// set theme by ID without reload
function settingsSetTheme(id) {
	if (!themeRegistry[id]) return;
	currentTheme = id;
	localStorage.setItem('_theme', String(currentTheme));
	document.body.setAttribute('data-theme', currentTheme);
	themeColorSync();
}

// turn the home page's recent notepads list on or off, without reload
function settingsToggleRecent() {
	showRecent = !showRecent;
	localStorage.setItem('_recentNotepads', showRecent ? '1' : '0');
	let _btn = document.getElementById('settings-recent-toggle');
	_btn.setAttribute('aria-checked', showRecent);
	iconSet(_btn.querySelector('.icon'), showRecent ? 'toggle-on' : 'toggle-off');
	buildRecentNotepads();
}

// change language: store preference and reload
function settingsChangeLanguage(code) {
	if (code === langCode) return;
	localStorage.setItem('_language', code);
	document.cookie = `lang=${code}; max-age=${60*60*24*365}; path=/; SameSite=Lax`;
	window.location.reload();
}

//** INITIALIZATION **//

document.addEventListener('DOMContentLoaded', function() { _appReadyPromise.then(async function() {
	_ppBuildPopup();// build the singleton palette picker popup
	// now that we have the current offline state, potentially toggle it based on internet connectivity
	if (launchWaits) {// the connection check has answered
		if (internetConn) {
			console.log('Internet connection detected.');
			if (offlineState == 1) setOfflineState("system", 0);
		} else {
			console.log('Internet connection not detected. Turning on Offline Mode.');
			setOfflineState("system", 1);
			reconnectStart();
		}
	} else if (!internetConn) {// the device reports no network at all
		setOfflineState("system", 1);
		reconnectStart();
	}
	document.body.setAttribute('data-internet', (internetConn) ? 1 : 0);
	// the connection check's answer, if it has come already; otherwise when it does
	if (!launchWaits) {
		if (connResult) connApply(); else connApplyOnReady = true;
	}
	// the site's move to its new domain: either leave for it now, or take in what the old domain handed over (see move.js)
	if (await moveAway()) return;
	await moveReceive();
	// apply the current theme to the body tag
	document.body.setAttribute('data-theme', currentTheme);
	themeColorSync();
	// refresh language cookie so PHP renders correctly on next page load
	document.cookie = `lang=${langCode}; max-age=${60*60*24*365}; path=/; SameSite=Lax`;
	// update all PHP-rendered locale strings from the JS locale (cookie may not have existed on this load)
	document.getElementById('splash-reload-button').textContent = locale.general.reload;
	document.getElementById('menu-button').title = locale.header.menu;
	document.getElementById('menu-button').setAttribute('aria-label', locale.header.menu);
	document.querySelector('.menu-app a').setAttribute('aria-label', locale.app.title);
	document.querySelector('.menu-app a span').textContent = locale.app.title;
	document.querySelector('.menu-about a').setAttribute('aria-label', locale.about.title);
	document.querySelector('.menu-about a span').textContent = locale.about.title;
	document.querySelector('.menu-credits a').setAttribute('aria-label', locale.credits.title);
	document.querySelector('.menu-credits a span').textContent = locale.credits.title;
	document.querySelector('.menu-contact a').setAttribute('aria-label', locale.contact.title);
	document.querySelector('.menu-contact a span').textContent = locale.contact.title;
	document.getElementById('offline-button').title = locale.header.offline_mode;
	document.getElementById('offline-button').setAttribute('aria-label', locale.header.offline_mode);
	document.getElementById('offline-text').textContent = locale.general.offline;
	document.getElementById('online-text').textContent = locale.general.online;
	document.querySelector('#notepad-input-label .label-text').innerHTML = locale.app.input_label;
	document.getElementById('notepad-input-info-button').title = locale.app.info;
	document.querySelector('#recent-notepads-label .label-text').textContent = locale.app.recent_label;
	let _recentText = document.querySelector('#recent-notepads-button > span');// by position, not id: a cached page from another version must still launch
	if (_recentText) _recentText.textContent = locale.app.recent;
	// the settings gear, in the header beside the menu button
	let _settingsBtn = document.createElement('button');
	_settingsBtn.id = 'settings-button';
	_settingsBtn.type = 'button';
	_settingsBtn.setAttribute('aria-label', locale.header.settings);
	_settingsBtn.setAttribute('title', locale.header.settings);
	_settingsBtn.innerHTML = icon('settings');
	_settingsBtn.addEventListener('click', function() { settingsModal(); });
	document.getElementById('header').appendChild(_settingsBtn);
	// prevent all form submits from reloading the page
	document.addEventListener('submit', function(e) {
		if (e.target.matches('form')) e.preventDefault();
	});
	// declare modal window click actions
	document.getElementById('modal').addEventListener('click', function(e) {
		if (!modalForce) modalToggle("off");
	});
	document.getElementById('modal-window').addEventListener('click', function(e) {
		e.stopPropagation();
	});
	// add listener to home page input
	let _npInput = document.getElementById('notepad-input');
	let _findBtn = document.getElementById('find-notepad-button');
	_npInput.addEventListener('input', function() {
		if (this.value == "") {
			if (!_findBtn.classList.contains('disabled')) _findBtn.classList.add('disabled');
		} else {
			if (_findBtn.classList.contains('disabled')) _findBtn.classList.remove('disabled');
			if ([...charSplitter.segment(this.value)].length >= npnameMaxChar) { this.value = [...charSplitter.segment(this.value)].slice(0, npnameMaxChar).map(function(s){return s.segment;}).join(''); }
		}
	});
	_npInput.addEventListener('keyup', function(e) {
		if ((e.key === "Enter") && (!_findBtn.classList.contains('disabled'))) {
			if (document.activeElement) document.activeElement.blur();
			_findBtn.click();
		}
	});
	// set the web app mode status as a body tag attribute; if web app, add listener
	document.body.setAttribute('data-web-app', (isInWebApp) ? 1 : 0);
	if (isInWebApp) {
		let _rnBtn = document.getElementById('recent-notepads-button');
		let _rn = document.getElementById('recent-notepads');
		// click only: a tap on iOS fires touchend and then click, and handling both toggled the list twice per tap
		_rnBtn.addEventListener('click', function() {
			let opening = _rnBtn.classList.toggle('active');
			anim(_rn, [
				{ maxHeight: getComputedStyle(_rn).maxHeight },
				{ maxHeight: opening ? `${_rn.scrollHeight}px` : '0px' }
			], { duration: 200, easing: 'ease-out', keep: true });
		});
	}
	// IndexedDB snapshot includes scroll position. Keep that updated on scroll.
	window.addEventListener('scroll', debounce(function() { idbSnapshotUpdate("pos"); }, 500));
	// run dispStickyExpand() now and also on screen scroll and resize
	dispStickyExpand();
	window.addEventListener('scroll', throttle(dispStickyExpand, 500));
	window.addEventListener('resize', debounce(dispStickyExpand, 500));
	// when the window crosses from mobile to desktop size or back, build/destroy the row tool buttons accordingly
	// (the browser calls this once, at the crossing, not on every resize)
	window.matchMedia(`(min-width: ${desktopWidth}px)`).addEventListener('change', function(e) {
		if (!document.getElementById('notepad').classList.contains('active-loc') || document.getElementById('notepad-table') === null) return;
		if (e.matches) {// mobile --> desktop
			buildNotepad("refresh", void 0, void 0, true);// rebuild the rows from the device's copy, for the tool buttons; no server call
		} else {// desktop --> mobile
			_ppClear(document.querySelector('#notepad-body .col-2 .note-tool-btns .color-selector'));
			document.querySelectorAll('#notepad-body .col-2 .note-tool-btns').forEach(function(el) { el.remove(); });
		}
	});
	// populate sticky button content
	let stickyButtonContent = [
		'<div id="sticky-buttons-expand-group">',
		'	<div id="sticky-buttons-expand">',
		`		<button id="sticky-refresh" type="button" class="button transparent" aria-label="${locale.notepad.refresh}" title="${locale.notepad.refresh}" onclick="buildNotepad('refresh');">`,
		'			<span class="icon-stack">' + icon('circle') + icon('redo', 'icon-stack-front') + '</span>',
		'		</button>',
		`		<button id="sticky-sort" type="button" class="button transparent" aria-label="${locale.notepad.sort}" title="${locale.notepad.sort}" onclick="sortModal();">`,
		'			<span class="icon-stack">' + icon('circle') + icon('sliders', 'icon-stack-front') + '</span>',
		'		</button>',
		`		<button id="sticky-expand-all" type="button" class="button transparent" aria-label="${locale.notepad.expand_all}" title="${locale.notepad.expand_all}" onclick="notesExpandAll();">`,
		'			<span class="icon-stack">' + icon('circle') + icon('expand', 'icon-stack-front') + '</span>',
		'		</button>',
		`		<button id="sticky-top" type="button" class="button transparent" aria-label="${locale.notepad.go_to_top}" title="${locale.notepad.go_to_top}">`,
		'			<span class="icon-stack">' + icon('circle') + icon('arrow-up', 'icon-stack-front') + '</span>',
		'		</button>',
		'	</div>',
		`	<button id="sticky-toggle" type="button" class="button transparent" aria-label="${locale.notepad.sticky_toggle}" title="${locale.notepad.sticky_toggle}" onclick="stickyExpandToggle();">`,
		'		<span class="icon-stack">' + icon('circle') + icon('dots-v', 'icon-stack-front') + '</span>',
		'	</button>',
		'</div>',
		`<button id="sticky-add" type="button" class="button transparent" aria-label="${locale.notepad.add_new}" title="${locale.notepad.add_new}" onclick="buildEdit();">`,
		'	<span class="icon-stack">' + icon('circle') + icon('plus', 'icon-stack-front') + '</span>',
		'</button>'
	].join("\n");
	document.getElementById('sticky-buttons').innerHTML = stickyButtonContent;
	expandAllButtonUpdate();
	document.getElementById('sticky-top').addEventListener('click', function() {
		window.scrollTo({top: 0, behavior: 'smooth'});
		return false;
	});
	// re-measure long notes whenever the notepad's content or the window width changes
	// (adding and removing notesMeasure's own hidden copies is not a change worth measuring again)
	let _onlyProbes = function(r) { return (r.type === 'childList') && Array.from(r.addedNodes).concat(Array.from(r.removedNodes)).every(function(nd) { return nd.classList && nd.classList.contains('note-probe'); }); };
	new MutationObserver(function(records) { if (!records.every(_onlyProbes)) notesMeasureSoon(); }).observe(document.getElementById('notepad'), { childList: true, subtree: true, characterData: true });
	// measure again whenever the notepad's width changes, which includes it appearing (hidden it is 0 wide: opening a
	// notepad, coming back from the edit page). Width only: folding doesn't depend on height, and iOS Safari changes the
	// height as its toolbars hide and show while scrolling.
	let _notesMeasureWidth = 0;
	new ResizeObserver(function(entries) {
		let w = Math.round(entries[entries.length - 1].contentRect.width);
		if (w === _notesMeasureWidth) return;
		_notesMeasureWidth = w;
		if (w > 0) notesMeasureSoon();
	}).observe(document.getElementById('notepad'));
	if (document.fonts && document.fonts.ready) document.fonts.ready.then(notesMeasureSoon);
	// the web font can arrive after launch (it loads separately, with a 3-second limit): measure again whenever a font loads
	if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', notesMeasureSoon);
	// define the onclick actions for all the buttons on the notes
	// these events are binded to document; they are not binded to any particular note and hence do not need to be called again
	document.addEventListener('click', function(e) {
		let _row = e.target.closest('.note-row');
		if (!_row) return;
		if (e.target.closest('.color-selector')) return;// handled by separate color picker listener
		if (e.target.closest('.move-up-button')) { moveUp(`#${_row.id}`); return; }
		if (e.target.closest('.move-down-button')) { moveDown(`#${_row.id}`); return; }
		if (e.target.closest('.expand-button')) { toolsToggle(`#${_row.id}`); return; }
		if (e.target.closest('.delete-button')) {
			// row buttons (desktop layout) sit one click from deleting, so they confirm; the mobile tools menu is already a second tap
			if (e.target.closest('.col-2')) deleteNoteModal(`#${_row.id}`); else deleteNote(`#${_row.id}`);
			return;
		}
		if (e.target.closest('.edit-button')) { buildEdit(`#${_row.id}`); return; }
		if (e.target.closest('.checkbox')) { checkBox(`#${_row.id}`); return; }
		if (e.target.closest('.note-more')) { noteToggle(`#${_row.id}`); return; }
	});
	// handle all color-selector button clicks (note-row, edit screen, change-all)
	document.addEventListener('click', function(e) {
		let el = e.target.closest('.color-selector');
		if (!el) return;
		if (!_pp.has(el)) {
			let opts = {};
			let _row = el.closest('.note-row');
			if (_row) {
				let _localId = Number(_row.getAttribute('data-local-id'));
				opts = {
					colorId: notepads[notepadIdLocal][_localId]['color'],
					change: function(colorId) { changeColor(`#${_row.id}`, colorId); }
				};
			} else if (el.closest('#color-change-all-button')) {
				opts = {
					label: locale.notepad.change_colors,
					change: function(colorId) {
						changeAllColors(colorId);
						_ppClear(el);
					}
				};
			} else {
				return;
			}
			_pp.set(el, { colorId: opts.colorId !== undefined ? opts.colorId : null, opts: opts, open: false, onDocClick: null });
		}
		_ppOpen(el, _pp.get(el));
	});
	if (clipboardAccess) {
		document.addEventListener('click', function(e) {
			let _btn = e.target.closest('.copy-button');
			if (!_btn || !e.target.closest('.note-row')) return;
			let thisId = e.target.closest('.note-row').id;
			window.clipboardButton = `#${thisId} .copy-button`;
			window.clipboardTarget = `#${thisId} .note-full`;
			let ntText = document.querySelector(window.clipboardTarget).textContent;
			navigator.clipboard.writeText(ntText).then(
				() => {
					_btn.classList.add('tooltipped', 'tooltipped-w');
					_btn.setAttribute('aria-label', locale.notepad.note_copy_success);
					window.setTimeout(function() {
						let _cb = document.querySelector(window.clipboardButton);
						if (_cb) { _cb.classList.remove('tooltipped', 'tooltipped-w'); _cb.removeAttribute('aria-label'); }
					}, 1000);
				},
				() => {
					_btn.classList.add('tooltipped', 'tooltipped-w');
					_btn.setAttribute('aria-label', locale.general.error);
					window.setTimeout(function() {
						let _cb = document.querySelector(window.clipboardButton);
						if (_cb) { _cb.classList.remove('tooltipped', 'tooltipped-w'); _cb.removeAttribute('aria-label'); }
					}, 1000);
				}
			);
		});
		document.addEventListener('touchstart', function(e) {
			if (!e.target.closest('#notepad-table .col-4')) return;
			if (e.target.closest('.note-more')) return;// the More/Less link is a tap, not a long-press to copy
			touchStatus = 'touchstart';
			touchTime = getUnixTimestampMS();
			touchCoorStart = e.targetTouches[0].clientY;
			touchId = `#${e.target.closest('.note-row').id}`;
			let _noteEl = document.querySelector(`${touchId} .col-4 .note`);
			if (_noteEl) _noteEl.classList.add('disable-select');
			noteCopyAnimation(touchId, "start");
		}, { passive: true });// never blocks scrolling, so let the browser scroll without waiting on it
		document.addEventListener('touchmove', function(e) {
			if (!e.target.closest('#notepad-table .col-4')) return;
			touchCoorMove = e.targetTouches[0].clientY;
			if ((touchCoorMove > (touchCoorStart + 15)) || (touchCoorMove < (touchCoorStart - 15))) {
				touchStatus = 'touchmove';
				noteCopyAnimation(touchId, "end");
			}
		}, { passive: true });
		document.addEventListener('touchend', function(e) {
			if (!e.target.closest('#notepad-table .col-4')) return;
			if (!touchId) return;
			noteCopyAnimation(touchId, "end");
			if (((getUnixTimestampMS() - touchTime) >= 1000) && (touchStatus == 'touchstart')) {
				window.noteCopyText = document.querySelector(`${touchId} .note-full`).textContent;
				navigator.clipboard.writeText(window.noteCopyText).then(
					() => {
						popupMsg(locale.popup.note_copied);
					},
					() => {
						let modalContent = [
							icon('close', '', `id="modal-close" role="button" aria-label="${locale.general.close}" onclick="modalToggle('off');"`, locale.general.close),
							'<div class="row modal-window-wrapper-top">',
							`	<button type="button" class="color red button large" aria-label="${locale.notepad.note_copy}" onclick="navigator.clipboard.writeText(window.noteCopyText);this.classList.remove('red');this.classList.add('green');this.textContent=locale.notepad.note_copy_success;">${locale.notepad.note_copy}</button>`,
							'</div>'
						].join("\n");
						document.getElementById('modal-window').innerHTML = modalContent;
						modalToggle("on");
					}
				);
			}
			let _noteEl2 = document.querySelector(`${touchId} .col-4 .note`);
			if (_noteEl2) _noteEl2.classList.remove('disable-select');
			touchStatus = touchTime = touchCoorStart = touchCoorMove = touchId = void 0;
		}, { passive: true });
		// the browser or OS took the touch away (link preview, system gesture, call): touchend won't come, so clean up without copying
		document.addEventListener('touchcancel', function() {
			if (!touchId) return;
			noteCopyAnimation(touchId, "end");
			let _noteEl3 = document.querySelector(`${touchId} .col-4 .note`);
			if (_noteEl3) _noteEl3.classList.remove('disable-select');
			touchStatus = touchTime = touchCoorStart = touchCoorMove = touchId = void 0;
		}, { passive: true });
	}
	// listen for browser back and forward buttons
	window.addEventListener('popstate', function(event) {
		if (document.getElementById('splash').offsetParent !== null) splashHandler("clear");// the back button on Chrome for Android is doing strange things, like putting the splash screen back up and not clearing it
		let state = event.state;
		if (state) {
			switch (state.loc) {
				case "notepad":
					if (typeof catalog[state.npidLocal] === 'undefined') {// removed from this device since (e.g. from the recent list): don't reopen it
						notepadIdLocal = void 0;
						if (document.getElementById('home').classList.contains('active-loc')) updateState("home", "replace"); else buildHome("jump");
						break;
					}
					notepadIdLocal = state.npidLocal;
					buildNotepad("jump");
					break;
				case "home":
					notepadIdLocal = void 0;
					buildHome("jump");
					break;
			}
		}
	});
	// build a list of recently opened notepads
	buildRecentNotepads();
	// execute launch state
	if (appLoc == "notepad") {
		if (typeof npScroll !== 'undefined') {
			buildNotepad("start", npScroll);
		} else {
			buildNotepad("start");
		}
	} else {
		buildHome("start");
		if (npLaunchFail) popupMsg(locale.popup.find_notepad_launch_fail, "red");
	}
}) });// end _appReadyPromise.then()
