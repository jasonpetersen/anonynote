// see https://stackoverflow.com/questions/46094912/added-non-passive-event-listener-to-a-scroll-blocking-touchstart-event
(function () {
    if (typeof EventTarget !== "undefined") {
        let func = EventTarget.prototype.addEventListener;
        EventTarget.prototype.addEventListener = function (type, fn, capture) {
            this.func = func;
            if(typeof capture !== "boolean"){
                capture = capture || {};
                if (capture.passive === undefined) capture.passive = false;// respect a listener that states its own passive setting
            }
            this.func(type, fn, capture);
        };
    };
}());


//** APPLICATION VARIABLES **//

let menuScroll;//remembers notepad scroll position when toggling the menu


//** FUNCTIONS **//

//* ANIMATION *//
// All motion on the site runs through the Web Animations API (element.animate()). Unlike a CSS
// transition, an explicit animation can't be skipped by the browser (iOS Safari skips some CSS
// transitions on long notepad pages), and opacity/transform animations run on the compositor.

// easing curves (cubic-bezier equivalents of the classic Penner easings)
const ease = {
	inOutQuad: 'cubic-bezier(0.45, 0, 0.55, 1)',
	inOutSine: 'cubic-bezier(0.37, 0, 0.63, 1)',
	outSine:   'cubic-bezier(0.61, 1, 0.88, 1)'
};

const _anims = new WeakMap();// element -> the animation anim() is currently running on it
const _hiding = new WeakSet();// elements animating out via animToggle() (their class comes off when it ends)

// Animate one element, a selector, or a list of elements from keyframes[0] to the last keyframe.
// opts: duration (ms, default 400), easing (default 'linear'), delay (ms), onDone (runs once, after
// every element finishes), keep (true = write the last keyframe into the inline style, for an end
// state that must persist). The end state holds until onDone has run; then the animation is removed
// so CSS and inline styles apply again. A newer anim() on the same element cancels the older one,
// and the cancelled call skips its onDone. Returns a promise of true (finished) or false (cancelled).
function anim(targets, keyframes, opts = {}) {
	let els = (typeof targets === 'string') ? Array.from(document.querySelectorAll(targets)) : (targets instanceof Element) ? [targets] : Array.from(targets);
	let last = keyframes[keyframes.length - 1];
	let finishOne = function(el) {
		if (opts.keep) for (let prop in last) if (!['offset', 'easing', 'composite'].includes(prop)) el.style[prop] = last[prop];
	};
	if (typeof Element.prototype.animate !== 'function') {// no Web Animations API: jump to the end state
		els.forEach(finishOne);
		if (opts.onDone) opts.onDone();
		return Promise.resolve(true);
	}
	let runs = els.map(function(el) {
		let prev = _anims.get(el);
		if (prev) prev.cancel();
		let a = el.animate(keyframes, { duration: opts.duration ?? 400, easing: opts.easing ?? 'linear', delay: opts.delay ?? 0, fill: 'both' });
		_anims.set(el, a);
		return a.finished.then(function() {
			if (_anims.get(el) === a) _anims.delete(el);
			finishOne(el);
			return a;
		}, function() { return null; });// cancelled by a newer anim() on this element
	});
	return Promise.all(runs).then(function(done) {
		let finished = done.every(Boolean);
		if (finished && opts.onDone) opts.onDone();
		done.forEach(function(a) { if (a) a.cancel(); });
		return finished;
	});
}

// stop any animation anim() is running on an element, without running its onDone
function animStop(el) {
	let a = _anims.get(el);
	if (a) { a.cancel(); _anims.delete(el); }
	_hiding.delete(el);
}

// is an element shown by animToggle()? (it has the class and isn't animating out)
function animShown(el, cls) {
	return el.classList.contains(cls) && !_hiding.has(el);
}

// Show or hide an element whose visibility comes from a class (e.g. .display), animating between
// hiddenFrame and shownFrame. The class goes on before an element animates in and comes off after it
// animates out, so it stays visible for the whole exit. Reversing mid-animation starts from wherever
// the element is. opts: as anim(); onDone runs after a completed hide or show.
function animToggle(el, cls, show, hiddenFrame, shownFrame, opts = {}) {
	if (!el || show === animShown(el, cls)) return;
	let from = show ? hiddenFrame : shownFrame, to = show ? shownFrame : hiddenFrame;
	if (_anims.has(el)) {// reversing: start from the current animated values
		let cs = getComputedStyle(el);
		from = {};
		for (let prop in to) from[prop] = cs[prop];
	}
	if (show) {
		_hiding.delete(el);
		el.classList.add(cls);
		anim(el, [from, to], opts);
	} else {
		_hiding.add(el);
		anim(el, [from, to], Object.assign({}, opts, { onDone: function() {
			_hiding.delete(el);
			el.classList.remove(cls);
			if (opts.onDone) opts.onDone();
		} }));
	}
}

//* ICONS *//

// The icon set is an inline SVG sprite in every page (src/pages/html/icons.svg). icon('trash') is the markup for one:
// <svg class="icon icon-trash">, sized and colored like text. cls adds classes; attrs (raw attributes) and title are
// for an icon that is itself a control (a close X), which then gets a <title> instead of being hidden from screen readers.
function icon(name, cls, attrs, title) {
	return `<svg class="icon icon-${name}${cls ? ' ' + cls : ''}"${attrs ? ' ' + attrs : ''}${title ? '' : ' aria-hidden="true"'}>` +
		`${title ? '<title>' + title + '</title>' : ''}<use href="#i-${name}"></use></svg>`;
}
// Change which icon an existing one shows (null: none). cls: its extra classes, as in icon().
function iconSet(el, name, cls) {
	el.setAttribute('class', name ? `icon icon-${name}${cls ? ' ' + cls : ''}` : 'icon');
	el.querySelector('use').setAttribute('href', name ? '#i-' + name : '');
}

//* MENU *//

// toggle the menu on and off
function toggleMenu() {
	let menuIcon = document.querySelector('#menu-button .icon');
	let menu = document.getElementById('menu');
	let opening = !animShown(menu, 'display');
	iconSet(menuIcon, opening ? 'close' : 'menu');
	animToggle(menu, 'display', opening, { opacity: 0, height: '0%' }, { opacity: 1, height: '100%' }, { duration: 500, easing: 'ease-out' });
	// no-scroll body styles
	if (opening) {
		document.addEventListener('keyup', menuEsc);
		menuScroll = window.scrollY;
		let offsetY = `${menuScroll * (-1)}px`;
		document.body.classList.add('noscroll');
		document.body.style.top = offsetY;
		let footerLocationCalc = window.innerHeight - document.getElementById('container').offsetHeight - document.getElementById('header').offsetHeight;
		if (footerLocationCalc <= 110) {
			let footer = document.getElementById('footer');
			footer.style.position = 'relative';
			footer.style.marginTop = `${footer.offsetHeight * -1}px`;
		}
	} else {
		document.removeEventListener('keyup', menuEsc);
		let footer = document.getElementById('footer');
		footer.style.position = '';
		footer.style.marginTop = '';
		document.body.classList.remove('noscroll');
		document.body.style.top = '';
		window.scrollTo(0, menuScroll);
	}
}

// listen for ESC key when menu is active
function menuEsc(e) {
	if ((e.key === "Escape") && (animShown(document.getElementById('menu'), 'display'))) {
		toggleMenu();
	}
}

//** ON DOM READY **//

document.addEventListener('DOMContentLoaded', function() {
	// we can't test for touch capability, but we can test for a touchevent action; swap out the "no-touchevents" class if a touchevent is detected
	window.addEventListener('touchstart', function onFirstTouch() {
		document.documentElement.classList.remove('no-touchevents');
		document.documentElement.classList.add('touchevents');
		window.removeEventListener('touchstart', onFirstTouch, false);
	}, false);
	// prevent hyperlinks with the 'nolink' class from executing
	document.addEventListener('click', function(e) {
		if (e.target.matches('a.nolink')) e.preventDefault();
	});
});
