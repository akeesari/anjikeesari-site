// Make all external links (to Medium.com) open in a new tab.
// Runs on every page, including pages loaded by Material's instant navigation.
document$.subscribe(function() {
    // Select all links on the page
    var links = document.querySelectorAll('a');

    links.forEach(function(link) {
        var href = link.getAttribute('href');

        // Check if the link is external (contains medium.com or starts with http/https and not the current domain)
        if (href && (href.includes('medium.com') ||
           (href.startsWith('http') && !href.includes(window.location.hostname)))) {
            link.setAttribute('target', '_blank');
            link.setAttribute('rel', 'noopener noreferrer'); // Security best practice
        }
    });
});

document.addEventListener('DOMContentLoaded', function() {
    // Make site name in header clickable and link to homepage
    var headerTitle = document.querySelector('.md-header__title');
    if (headerTitle) {
        // Remove any existing link if present and wrap content
        var existingLink = headerTitle.querySelector('a');
        if (!existingLink) {
            // Make the entire title clickable
            headerTitle.style.cursor = 'pointer';
            headerTitle.addEventListener('click', function(e) {
                e.preventDefault();
                e.stopPropagation();
                window.location.href = '/';
            });
        }
    }
});

// ============================================
// TEXT-TO-SPEECH FEATURE
// Browser speech, read block by block (Chrome cuts off long utterances),
// best available voice, current block highlighted, speed saved in
// localStorage 'ak-tts-rate'. Controls: the "Listen to this ..." bar under
// the title (.ak-listen: play/pause, stop, speed) and, on book pages, the
// headphones button in the floating reader bar.
// Phones: the first speak() must run inside the tap itself (iOS ignores it
// after a timer), Android cannot pause, and speak() straight after cancel()
// is dropped. So a tap speaks at once, pause cancels and resume re-reads the
// current block, and a restart waits briefly after cancel().
// ============================================

let listenBar = null;
let listenButton = null;
let speedButton = null;
let listenNoun = 'page';

// Material Design icons (same set the theme bundles)
const TTS_ICONS = {
    play: 'M8 5.14v14l11-7-11-7Z',
    pause: 'M14 19h4V5h-4M6 19h4V5H6v14Z',
    stop: 'M18 18H6V6h12v12Z'
};
const ttsIcon = name => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + TTS_ICONS[name] + '"/></svg>';
let isPlaying = false;
let isPaused = false;
let ttsQueue = [];
let ttsIndex = 0;
let ttsRun = 0;
let ttsUtterance = null; // kept so iOS does not drop it before onend fires
let ttsPlainVoice = false; // set when the chosen voice stayed silent: use the browser default
const TTS_TOUCH = window.matchMedia('(pointer: coarse)').matches;

const TTS_RATES = [0.8, 1, 1.25, 1.5, 1.75];
const TTS_SKIP = 'pre, .highlight, .md-typeset__table, table, .md-nav, .md-footer, ' +
    '.md-sidebar, .md-source-file, .md-content__button, nav, aside, ' +
    '.ak-articles, .ak-search-index, .ak-reader, .ak-listen';
const TTS_SKIP_INNER = 'code, .headerlink, .md-annotation, button, .admonition-title, script, style';

function ttsRate() {
    const r = parseFloat(localStorage.getItem('ak-tts-rate'));
    return TTS_RATES.includes(r) ? r : 1;
}

// Prefer natural/neural/enhanced voices in the page language
function ttsVoice() {
    if (ttsPlainVoice) return null;
    let voices = window.speechSynthesis.getVoices();
    // Phones: on-device voices only, a network voice can stay silent
    if (TTS_TOUCH && voices.some(v => v.localService)) voices = voices.filter(v => v.localService);
    if (!voices.length) return null;
    const lang = (document.documentElement.lang || 'en').slice(0, 2).toLowerCase();
    const local = voices.filter(v => v.lang.toLowerCase().startsWith(lang));
    const pool = local.length ? local : voices;
    const score = v => {
        const n = v.name.toLowerCase();
        let s = 0;
        if (/natural|neural|online/.test(n)) s += 8;
        if (/premium|enhanced/.test(n)) s += 6;
        if (/google/.test(n)) s += 4;
        if (/samantha|ava|allison|daniel|aria|jenny|guy/.test(n)) s += 3;
        if (/en[-_]us/i.test(v.lang)) s += 1;
        if (v.default) s += 1;
        if (/compact|espeak/.test(n)) s -= 5;
        return s;
    };
    return pool.slice().sort((x, y) => score(y) - score(x))[0];
}

function ttsBlocks() {
    const root = document.querySelector('.md-content__inner');
    if (!root) return [];
    const blocks = [];
    root.querySelectorAll('h2, h3, h4, p, li, blockquote, dt, dd').forEach(el => {
        if (el.closest(TTS_SKIP)) return;
        // Leaf blocks only: skip a list item whose text is in nested paragraphs
        if (el.querySelector('p, li')) return;
        const clone = el.cloneNode(true);
        clone.querySelectorAll(TTS_SKIP_INNER).forEach(n => n.remove());
        const text = clone.textContent.replace(/\s+/g, ' ').trim();
        if (text.length > 1) blocks.push({ el, text });
    });
    return blocks;
}

function ttsClearHighlight() {
    document.querySelectorAll('.ak-tts-current').forEach(el => el.classList.remove('ak-tts-current'));
}

function ttsStop() {
    ttsRun++;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    isPlaying = false;
    isPaused = false;
    ttsQueue = [];
    ttsIndex = 0;
    ttsClearHighlight();
    ttsUpdateButton();
}

function ttsUpdateButton() {
    document.documentElement.classList.toggle('ak-tts-on', isPlaying);
    const state = !isPlaying ? 'idle' : (isPaused ? 'paused' : 'playing');
    // Headphones button in the book reader bar
    const float = document.querySelector('.ak-reader [data-act="listen"]');
    if (float) {
        float.setAttribute('aria-pressed', String(state === 'playing'));
        float.setAttribute('title', state === 'playing' ? 'Pause listening' : 'Listen to this chapter');
    }
    if (!listenBar) return;
    listenBar.dataset.state = state;
    const label = state === 'playing' ? 'Pause' : (state === 'paused' ? 'Resume' : 'Listen to this ' + listenNoun);
    listenButton.querySelector('.ak-listen__ico').innerHTML = ttsIcon(state === 'playing' ? 'pause' : 'play');
    listenButton.querySelector('.ak-listen__label').textContent = label;
    listenButton.setAttribute('aria-label', label);
    listenBar.querySelector('.ak-listen__stop').hidden = state === 'idle';
    listenBar.querySelector('.ak-listen__hint').hidden = state === 'idle';
    if (state === 'idle') ttsHint(TTS_HINT);
}

const TTS_HINT = 'Tap any paragraph to listen from there.' +
    (TTS_TOUCH ? ' No sound? Turn off silent mode and turn up the media volume.' : '');

function ttsHint(text) {
    const hint = listenBar && listenBar.querySelector('.ak-listen__hint');
    if (hint) hint.textContent = text;
}

function ttsSpeakNext(run) {
    if (run !== ttsRun) return;
    ttsClearHighlight();
    if (ttsIndex >= ttsQueue.length) { ttsStop(); return; }
    const block = ttsQueue[ttsIndex];
    block.el.classList.add('ak-tts-current');
    const rect = block.el.getBoundingClientRect();
    if (rect.top < 80 || rect.bottom > window.innerHeight - 40) {
        block.el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    const u = new SpeechSynthesisUtterance(block.text);
    const voice = ttsVoice();
    // Android reports "en_US"; the utterance needs "en-US"
    if (voice) { u.voice = voice; u.lang = voice.lang.replace('_', '-'); }
    else u.lang = document.documentElement.lang || 'en';
    u.rate = ttsRate();
    let started = false;
    const index = ttsIndex;
    u.onstart = u.onboundary = () => { started = true; };
    u.onend = () => { started = true; if (run === ttsRun) { ttsIndex++; ttsSpeakNext(run); } };
    // Nothing started: try once more with the browser's default voice, then say so
    setTimeout(() => {
        if (started || run !== ttsRun || index !== ttsIndex) return;
        if (!ttsPlainVoice && voice) {
            ttsPlainVoice = true;
            window.speechSynthesis.cancel();
            setTimeout(() => ttsSpeakNext(run), 100);
        } else {
            ttsHint('Your browser did not start speaking. Check that a text-to-speech voice is installed.');
        }
    }, 4000);
    u.onerror = e => {
        if (run !== ttsRun || e.error === 'interrupted' || e.error === 'canceled') return;
        console.error('Text-to-speech error:', e.error);
        ttsStop();
    };
    ttsUtterance = u;
    window.speechSynthesis.speak(u);
}

// Index of the first block on screen, or 0 near the top of the page
function ttsFirstVisible() {
    if (window.scrollY < 200) return 0;
    ttsQueue = ttsBlocks();
    const i = ttsQueue.findIndex(b => b.el.getBoundingClientRect().bottom > 120);
    return i < 0 ? 0 : i;
}

function ttsStart(fromIndex) {
    const synth = window.speechSynthesis;
    const run = ++ttsRun;
    const busy = synth.speaking || synth.pending;
    if (busy) synth.cancel();
    if (!ttsQueue.length) ttsQueue = ttsBlocks();
    if (!ttsQueue.length) { alert('No content to read'); return; }
    ttsIndex = fromIndex || 0;
    isPlaying = true;
    isPaused = false;
    ttsUpdateButton();
    // Idle: speak now, inside the tap. Busy: let cancel() settle first.
    if (busy) setTimeout(() => ttsSpeakNext(run), 100);
    else ttsSpeakNext(run);
}

// Android has no working pause(), so pause stops the current block and
// resume reads it again from its start.
function ttsPause() {
    ttsRun++;
    window.speechSynthesis.cancel();
    isPaused = true;
    ttsUpdateButton();
}

// Play, pause or resume. Called straight from a tap (see the note on phones above).
function ttsToggle() {
    if (isPlaying && !isPaused) ttsPause();
    else if (isPaused) ttsStart(ttsIndex);
    else ttsStart(ttsFirstVisible());
}

function initializeTTS() {
    // Stop reading from the previous page (instant navigation)
    ttsStop();
    // Instant navigation replaced the page: forget the old bar
    if (listenBar && !listenBar.isConnected) listenBar = listenButton = speedButton = null;

    // Only run on article, research, and tools pages
    const path = window.location.pathname;
    const enabled = path.includes('/articles/') || path.includes('/research/') ||
                    (path.includes('/books/') && !/\/books\/(index\.html)?$/.test(path)) ||
                    path.includes('/developertools/');
    if (!enabled || !('speechSynthesis' in window)) return;

    const float = document.querySelector('.ak-reader [data-act="listen"]');
    const articleHeading = document.querySelector('.md-content h1');
    // Pages that hide their h1 (the Research landing page) get no player
    if (!articleHeading || getComputedStyle(articleHeading).display === 'none') return;
    if (document.querySelector('.md-content .ak-listen')) return;

    // Load the voice list early (some browsers fill it asynchronously)
    window.speechSynthesis.getVoices();

    listenNoun = path.includes('/books/') ? 'chapter' : (path.includes('/articles/') ? 'article' : 'page');
    const words = ttsBlocks().reduce((n, b) => n + b.text.split(' ').length, 0);
    if (!words) return;

    listenBar = document.createElement('div');
    listenBar.className = 'ak-listen';
    listenBar.setAttribute('role', 'group');
    listenBar.setAttribute('aria-label', 'Listen to this ' + listenNoun);
    listenBar.innerHTML =
        '<button type="button" id="listen-button" class="ak-listen__main">' +
            '<span class="ak-listen__ico"></span><span class="ak-listen__label"></span>' +
            '<span class="ak-listen__mins"></span></button>' +
        '<button type="button" class="ak-listen__btn ak-listen__stop" aria-label="Stop listening" title="Stop" hidden>' + ttsIcon('stop') + '</button>' +
        '<button type="button" class="ak-listen__btn ak-listen__speed" title="Reading speed"></button>' +
        '<span class="ak-listen__hint" role="status" hidden></span>';
    listenButton = listenBar.querySelector('.ak-listen__main');
    speedButton = listenBar.querySelector('.ak-listen__speed');

    const showRate = () => {
        speedButton.textContent = ttsRate() + '×';
        speedButton.setAttribute('aria-label', 'Reading speed ' + ttsRate() + ' times');
        // About 160 spoken words a minute at 1×
        listenBar.querySelector('.ak-listen__mins').textContent =
            Math.max(1, Math.round(words / 160 / ttsRate())) + ' min';
    };
    showRate();

    // Under the title, or under the byline on article pages
    const byline = articleHeading.nextElementSibling;
    (byline && byline.classList.contains('ak-byline') ? byline : articleHeading).after(listenBar);
    if (float) float.hidden = false;
    ttsUpdateButton();

    // No timer here: speech must start inside the tap or phones block it
    listenButton.addEventListener('click', ttsToggle);
    listenBar.querySelector('.ak-listen__stop').addEventListener('click', ttsStop);

    speedButton.addEventListener('click', () => {
        const next = TTS_RATES[(TTS_RATES.indexOf(ttsRate()) + 1) % TTS_RATES.length];
        localStorage.setItem('ak-tts-rate', String(next));
        showRate();
        // Apply the new speed from the current block
        if (isPlaying && !isPaused) ttsStart(ttsIndex);
    });
}

window.addEventListener('beforeunload', () => {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
});

// While read-aloud is on (playing or paused), clicking a paragraph reads from it.
// Links, buttons and text selections keep their normal behaviour.
document.addEventListener('click', e => {
    if (!isPlaying || !ttsQueue.length) return;
    if (e.target.closest('a, button, input, label, summary')) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const i = ttsQueue.findIndex(b => b.el.contains(e.target));
    if (i >= 0) ttsStart(i);
});

// Initialize on page load
document.addEventListener('DOMContentLoaded', initializeTTS);

// Re-initialize on Material navigation (instant loading)
document$.subscribe(function() {
    initializeTTS();
});

// ============================================
// ARTICLES HUB (articles/1-article-collection/)
// Topic filter, text filter and sort over the server-rendered rows
// (partials/ak-articles.html). Rows are moved, not rebuilt, so link
// attributes set above (Medium links in a new tab) are kept.
// ?topic=<key> preselects a topic.
// ============================================

function initializeArticlesHub() {
    const list = document.getElementById('ak-list');
    if (!list) return;
    // Topic sections show their newest PREVIEW cards until a topic or search is chosen
    const PREVIEW = 6;
    const sections = Array.from(list.querySelectorAll('.ak-sec'));
    const featured = document.getElementById('ak-featured');
    const search = document.getElementById('ak-q');
    const sort = document.getElementById('ak-sort');
    const empty = document.getElementById('ak-empty');
    const buttons = Array.from(document.querySelectorAll('.ak-f[data-f], .ak-chip[data-f]'));
    const topics = buttons.map(function(b) { return b.dataset.f; });
    const requested = new URLSearchParams(window.location.search).get('topic');
    let topic = topics.includes(requested) ? requested : 'all';

    function byOrder(order) {
        return function(a, b) {
            if (order === 'short') return Number(a.dataset.mins) - Number(b.dataset.mins);
            // Undated cards go last in both date orders
            const x = a.dataset.date || (order === 'old' ? '9999' : '0000');
            const y = b.dataset.date || (order === 'old' ? '9999' : '0000');
            return order === 'old' ? x.localeCompare(y) : y.localeCompare(x);
        };
    }

    function render() {
        const text = search.value.trim().toLowerCase();
        const browsing = topic === 'all' && !text;
        let shownTotal = 0;
        sections.forEach(function(sec) {
            const grid = sec.querySelector('.ak-grid');
            const cards = Array.from(grid.children).sort(byOrder(sort.value));
            const match = cards.filter(function(c) {
                return (topic === 'all' || c.dataset.cat === topic) && c.dataset.text.includes(text);
            });
            // While browsing, featured articles show only in the Featured row
            const preview = browsing ? match.filter(function(c) { return !c.dataset.feat; }) : match;
            const limit = browsing ? PREVIEW : Infinity;
            cards.forEach(function(c) {
                const i = preview.indexOf(c);
                c.hidden = i < 0 || i >= limit;
                grid.appendChild(c);
            });
            sec.hidden = match.length === 0;
            sec.querySelector('.ak-more').hidden = preview.length <= limit;
            shownTotal += match.length;
        });
        if (featured) featured.hidden = !browsing;
        empty.hidden = shownTotal > 0;
        buttons.forEach(function(b) {
            const on = b.dataset.f === topic;
            b.classList.toggle('on', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
    }

    function choose(f) {
        topic = f;
        const url = new URL(window.location.href);
        if (topic === 'all') url.searchParams.delete('topic');
        else url.searchParams.set('topic', topic);
        history.replaceState(history.state, '', url);
        render();
    }

    buttons.forEach(function(b) {
        b.addEventListener('click', function() { choose(b.dataset.f); });
    });
    // "View all N" opens that topic and scrolls back to the filters
    list.querySelectorAll('.ak-more').forEach(function(b) {
        b.addEventListener('click', function() {
            choose(b.dataset.f);
            search.scrollIntoView({ block: 'center' });
        });
    });
    search.addEventListener('input', render);
    sort.addEventListener('change', render);
    render();
}

document$.subscribe(initializeArticlesHub);

// ============================================
// BOOK READER (book pages, partials/ak-reader.html)
// Settings live in localStorage "ak-reader" and on <html> (data-ak-font,
// data-ak-tone, data-ak-width, data-ak-focus, --ak-read-size); the inline
// script in main.html applies them before the page paints.
// Light and dark use Material's own palette switch, so the choice is shared
// with the rest of the site; sepia is the light scheme plus data-ak-tone.
// ============================================

const AK_READER_SIZES = [15, 16, 17, 18, 20, 22, 24];

function akReaderLoad() {
    try { return JSON.parse(localStorage.getItem('ak-reader') || '{}'); } catch (e) { return {}; }
}

function akReaderApply(s) {
    const d = document.documentElement;
    ['font', 'tone', 'width', 'focus'].forEach(function(k) {
        if (s[k]) d.setAttribute('data-ak-' + k, s[k]); else d.removeAttribute('data-ak-' + k);
    });
    if (s.size) d.style.setProperty('--ak-read-size', s.size + 'px'); else d.style.removeProperty('--ak-read-size');
}

function akReaderSave(s) {
    Object.keys(s).forEach(function(k) { if (!s[k]) delete s[k]; });
    try { localStorage.setItem('ak-reader', JSON.stringify(s)); } catch (e) { /* private mode */ }
    akReaderApply(s);
}

function akSetScheme(scheme) {
    const input = document.querySelector('form[data-md-component="palette"] input[data-md-color-scheme="' + scheme + '"]');
    if (input && !input.checked) input.click();
}

function akReaderSync(root) {
    const s = akReaderLoad();
    const dark = document.body.getAttribute('data-md-color-scheme') === 'slate';
    const tone = dark ? 'dark' : (s.tone === 'sepia' ? 'sepia' : 'light');
    root.querySelectorAll('[data-set]').forEach(function(b) {
        const val = b.dataset.set === 'tone' ? tone : (s[b.dataset.set] || '');
        b.setAttribute('aria-pressed', String(b.dataset.val === val));
    });
    root.querySelector('[data-act="focus"]').setAttribute('aria-pressed', String(s.focus === 'on'));
}

function akReaderUpdateProgress() {
    const bar = document.querySelector('.ak-progress span');
    if (!bar) return;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    bar.style.width = (max > 0 ? Math.min(100, window.scrollY / max * 100) : 0) + '%';
}

function initializeBookReader() {
    const root = document.querySelector('[data-ak-reader]');
    if (!root) return;
    const panel = root.querySelector('.ak-reader__panel');
    const panelBtn = root.querySelector('[data-act="panel"]');
    const setPanel = function(open) {
        panel.hidden = !open;
        panelBtn.setAttribute('aria-expanded', String(open));
    };

    root.addEventListener('click', function(e) {
        const b = e.target.closest('button');
        if (!b) return;
        const s = akReaderLoad();
        const act = b.dataset.act;
        if (act === 'listen') { ttsToggle(); return; }
        if (act === 'panel') { akReaderSync(root); setPanel(panel.hidden); return; }
        if (act === 'focus') s.focus = s.focus === 'on' ? '' : 'on';
        if (act === 'smaller' || act === 'larger') {
            const cur = s.size || (window.innerWidth <= 600 ? 17 : 18);
            let i = AK_READER_SIZES.indexOf(cur);
            if (i < 0) i = 3;
            i = Math.max(0, Math.min(AK_READER_SIZES.length - 1, i + (act === 'larger' ? 1 : -1)));
            s.size = AK_READER_SIZES[i];
        }
        if (act === 'reset') { akSetScheme('slate'); akReaderSave({ focus: s.focus }); akReaderSync(root); return; }
        if (b.dataset.set === 'tone') {
            akSetScheme(b.dataset.val === 'dark' ? 'slate' : 'default');
            s.tone = b.dataset.val === 'sepia' ? 'sepia' : '';
        } else if (b.dataset.set) {
            s[b.dataset.set] = b.dataset.val;
        }
        akReaderSave(s);
        akReaderSync(root);
        akReaderUpdateProgress();
    });

    akReaderSync(root);
    akReaderUpdateProgress();
}

// Esc closes the panel, then leaves focus mode (registered once)
document.addEventListener('keydown', function(e) {
    if (e.key !== 'Escape' || !document.querySelector('[data-ak-reader]')) return;
    const panel = document.querySelector('.ak-reader__panel');
    if (panel && !panel.hidden) {
        panel.hidden = true;
        document.querySelector('[data-act="panel"]').setAttribute('aria-expanded', 'false');
        return;
    }
    const s = akReaderLoad();
    if (s.focus === 'on') {
        s.focus = '';
        akReaderSave(s);
        akReaderSync(document.querySelector('[data-ak-reader]'));
    }
});

// A click outside the reader closes its panel (registered once). Ignores the
// synthetic click akSetScheme sends to Material's palette switch.
document.addEventListener('click', function(e) {
    if (!e.isTrusted) return;
    const root = document.querySelector('[data-ak-reader]');
    const panel = root && root.querySelector('.ak-reader__panel');
    if (panel && !panel.hidden && !root.contains(e.target)) {
        panel.hidden = true;
        root.querySelector('[data-act="panel"]').setAttribute('aria-expanded', 'false');
    }
});

window.addEventListener('scroll', akReaderUpdateProgress, { passive: true });
window.addEventListener('resize', akReaderUpdateProgress);

// The reader markup is re-rendered on every page load (instant navigation)
document$.subscribe(initializeBookReader);

// ============================================
// READING POSITION (book chapters, pages with the book reader)
// The first block on screen is saved by its text in localStorage "ak-pos"
// ({ path: { t, at } }, newest 100 kept), so edits to a chapter don't
// send readers to the wrong place. Reopening a chapter without a #hash
// scrolls back there and shows a "Start over" note.
// ============================================

const AK_POS_KEY = 'ak-pos';
const AK_POS_TOP = 120; // header and tabs height

function akPosLoad() {
    try { return JSON.parse(localStorage.getItem(AK_POS_KEY) || '{}'); } catch (e) { return {}; }
}

function akPosStore(all) {
    const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
    keys.slice(100).forEach(k => delete all[k]);
    try { localStorage.setItem(AK_POS_KEY, JSON.stringify(all)); } catch (e) { /* private mode */ }
}

function akPosText(el) {
    return el.textContent.replace(/\s+/g, ' ').trim().slice(0, 80);
}

function akPosBlocks() {
    const root = document.querySelector('.md-content__inner');
    return root ? Array.from(root.querySelectorAll('h2, h3, h4, p, li')).filter(el => !el.closest('pre, nav, .ak-reader')) : [];
}

function akPosSave() {
    if (!document.querySelector('[data-ak-reader]')) return;
    const all = akPosLoad();
    const path = window.location.pathname;
    if (window.scrollY < 200) {
        delete all[path];
    } else {
        const el = akPosBlocks().find(b => b.getBoundingClientRect().bottom > AK_POS_TOP);
        if (!el) return;
        all[path] = { t: akPosText(el), at: Date.now() };
    }
    akPosStore(all);
}

let akPosTimer = null;
window.addEventListener('scroll', function() {
    clearTimeout(akPosTimer);
    akPosTimer = setTimeout(akPosSave, 400);
}, { passive: true });

function akPosNote() {
    const note = document.createElement('div');
    note.className = 'ak-pos-note';
    note.setAttribute('role', 'status');
    note.innerHTML = '<span>Continued where you left off</span><button type="button">Start over</button>';
    note.querySelector('button').addEventListener('click', function() {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        note.remove();
    });
    document.body.appendChild(note);
    setTimeout(() => note.remove(), 7000);
}

function initializeReadingPosition() {
    document.querySelectorAll('.ak-pos-note').forEach(n => n.remove());
    if (!document.querySelector('[data-ak-reader]') || window.location.hash) return;
    const saved = akPosLoad()[window.location.pathname];
    if (!saved) return;
    const el = akPosBlocks().find(b => akPosText(b) === saved.t);
    if (!el) return;
    window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - AK_POS_TOP });
    akPosNote();
}

document$.subscribe(initializeReadingPosition);
