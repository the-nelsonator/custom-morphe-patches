// @name Swipe between posts
// @description Full-screen media viewer: keep swiping past the first/last item into the previous/next post with media.
// @author the-nelsonator
// @version 1.1.0

// A Bettercord "Custom & local add-on" (not a Morphe patch). See README.md in this folder.
const { metro, patcher, ui, onUnload } = bettercord;
// Older Bettercord versions (0.0.11) give add-ons no logger.
const logger = bettercord.logger || { info() {}, warn() {}, error() {} };

const PER_SIDE = 60;       // media added on each side when the viewer opens
const NEAR_END = 2;        // load more when this close to either end
const PAGE = 50;           // messages per history request
const MAX_EMPTY_PAGES = 4; // stop after this many pages in a row without media
const SETTLE_MS = 350;     // the viewer must be still this long before items are added in front

const timers = new Set();
let stopped = false;
let session = null;
let syncer = null;
let selectThumbnail = null;
const mods = {};

function later(fn, ms) {
    const id = setTimeout(() => {
        timers.delete(id);
        if (stopped) return;
        try { fn(); } catch (e) { logger.warn("timer", e); }
    }, ms);
    timers.add(id);
}

// ---- Finding Discord's modules -------------------------------------------------------------------------------------
// Module numbers change with every Discord version, and Discord's release builds have no list to search, so each
// supported version needs its own numbers. Whatever a number gives is checked before use.
const BUILDS = ["359.20", "357.17", "355.10"];
const isFn = f => typeof f === "function";
const WANTED = {
    media: { ids: [8921, 8868, 8633], test: m => isFn(m.extractMediaSourcesFromMessage) && isFn(m.flattenSource) },
    opener: { ids: [8915, 8862, 8627], test: m => isFn(m.openMediaModal) },
    store: { ids: [8916, 8863, 8628], test: m => m.MediaViewerSourcesStore && isFn(m.MediaViewerSourcesStore.setState) },
    // Not known for 357.17: there, older posts beyond the loaded messages aren't added.
    syncer: { ids: [8946, null, 10193], test: m => isFn(m.useMediaViewerSyncer) },
    messages: { ids: [6168, 6449, 6362], test: m => m.default && isFn(m.default.getMessages) },
    records: { ids: [6170, 6451, 6364], test: m => isFn(m.createMessageRecord) },
    http: { ids: [1287, 1286, 1285], test: m => m.HTTP && isFn(m.HTTP.get) },
    endpoints: { ids: [1071, 1071, 1072], test: m => m.Endpoints && isFn(m.Endpoints.MESSAGES) }
};
function load(key, build) {
    if (WANTED[key].ids[build] == null) return null;
    try {
        const m = metro.require(WANTED[key].ids[build]);
        return m && WANTED[key].test(m) ? m : null;
    } catch (_) { return null; }
}
// Decided by a module every Discord version loads at start-up, so other versions' numbers never load something unrelated.
let build = -1;
function locate(keys) {
    if (build < 0) build = BUILDS.findIndex((_, i) => !!load("http", i));
    if (build < 0) return false;
    keys.forEach(key => { if (!mods[key]) mods[key] = load(key, build); });
    return keys.every(k => mods[k]);
}
function missing(keys) {
    return build < 0 ? "needs Discord " + BUILDS.join(", ") : "couldn't find " + keys.filter(k => !mods[k]).join(", ") + " in Discord " + BUILDS[build];
}

// ---- Media of one message ------------------------------------------------------------------------------------------
// A source can be a list of variants of the same picture (still, animated).
const first = s => Array.isArray(s) ? s[0] : s;

// Snowflakes are too big for numbers: compare by length, then as text.
function compareIds(a, b) {
    a = String(a); b = String(b);
    if (a.length !== b.length) return a.length - b.length;
    return a < b ? -1 : a > b ? 1 : 0;
}

function mediaOf(message, guildId) {
    try {
        if (!message || message.blocked || message.ignored) return [];
        const snapshot = message.messageSnapshots && message.messageSnapshots[0];
        const content = snapshot && snapshot.message || message;
        if (!content.attachments || !content.embeds) return [];
        const usable = s => {
            const f = first(s);
            // disableDownload marks players embedded from other sites (YouTube, TikTok): these start loading a web page.
            return !!f && !!f.uri && !f.noCarousel && !f.disableDownload;
        };
        // An embed gives either one source (possibly with variants) or a list of separate ones; Discord treats both the same.
        const all = mods.media.extractMediaSourcesFromMessage(message, content, guildId) || [];
        const out = all.filter(s => usable(s) && first(s).accessoryType !== "embed");
        content.embeds.forEach((embed, i) => {
            const own = all.filter(s => usable(s) && first(s).accessoryType === "embed" && first(s).mediaIndex === i);
            if (own.length) { own.forEach(s => out.push(s)); return; }
            // Pictures in rich embeds (bot posts) are only offered through this one.
            if (!embed || !(embed.image || embed.images) || !isFn(mods.media.extractMediaSourcesFromEmbed)) return;
            (mods.media.extractMediaSourcesFromEmbed(message, content, embed, i, guildId) || []).forEach(s => { if (usable(s)) out.push(s); });
        });
        if (content.components && content.components.length && isFn(mods.media.extractMediaFromMessageComponents)) {
            (mods.media.extractMediaFromMessageComponents(message, content, guildId) || []).forEach(c => {
                if (c && usable(c.sources)) out.push(c.sources);
            });
        }
        return out;
    } catch (e) {
        logger.warn("couldn't read a message's media", e);
        return [];
    }
}

// ---- Walking through the channel -----------------------------------------------------------------------------------
function loaded(channelId) {
    const list = mods.messages.default.getMessages(channelId);
    return list && isFn(list.toArray) ? { list, all: list.toArray() } : null;
}

// Walks away from side.cursor through `messages` (nearest first) until `limit` media are found.
function collect(messages, side, guildId, limit) {
    let found = [];
    for (let i = 0; i < messages.length && found.length < limit; i++) {
        const media = mediaOf(messages[i], guildId);
        found = side.older ? media.concat(found) : found.concat(media);
        side.cursor = messages[i].id;
    }
    return found;
}

// Loaded messages beyond the cursor, nearest first. null = the chat no longer holds the cursor, so there may be a gap.
function loadedBeyond(s, side) {
    const chat = loaded(s.channelId);
    if (!chat || !chat.all.some(m => m.id === side.cursor)) return null;
    const beyond = chat.all.filter(m => side.older ? compareIds(m.id, side.cursor) < 0 : compareIds(m.id, side.cursor) > 0);
    return side.older ? beyond.reverse() : beyond;
}

function fetchBeyond(s, side) {
    const query = { limit: PAGE };
    query[side.older ? "before" : "after"] = side.cursor;
    return mods.http.HTTP.get({ url: mods.endpoints.Endpoints.MESSAGES(s.channelId), query, retries: 1, oldFormErrors: true, rejectWithError: false })
        .then(res => {
            const raw = res && Array.isArray(res.body) ? res.body : [];
            if (raw.length < PAGE) side.done = true;
            return raw.map(r => mods.records.createMessageRecord(r))
                .sort((a, b) => side.older ? compareIds(b.id, a.id) : compareIds(a.id, b.id));
        });
}

function isLive(s) {
    return !stopped && session === s && mods.store.MediaViewerSourcesStore.getField("sources") === s.sources;
}

function loadMore(s, side) {
    if (side.busy || side.done) return;
    side.busy = true;
    let empty = 0;
    const finish = () => { side.busy = false; };
    const step = () => {
        if (!isLive(s)) return finish();
        const local = loadedBeyond(s, side);
        if (local && local.length) {
            const media = collect(local, side, s.guildId, PER_SIDE);
            if (media.length) return deliver(s, side, media, finish);
        } else if (local && !side.older && !loaded(s.channelId).list.hasMoreAfter) {
            return finish(); // at the newest message; checked again on the next swipe
        }
        if (local && side.older && loaded(s.channelId).list.hasMoreBefore === false) { side.done = true; return finish(); }
        if (!locate(["http", "endpoints", "records"])) return finish();
        return fetchBeyond(s, side).then(messages => {
            const media = collect(messages, side, s.guildId, Infinity);
            if (media.length) return deliver(s, side, media, finish);
            if (side.done || ++empty >= MAX_EMPTY_PAGES) return finish();
            later(() => { Promise.resolve().then(step).catch(fail); }, 300);
        });
    };
    const fail = e => { side.done = true; finish(); logger.warn("couldn't load more messages", e); };
    Promise.resolve().then(step).catch(fail);
}

// ---- Adding media to the open viewer -------------------------------------------------------------------------------
function deliver(s, side, media, finish) {
    if (!isLive(s)) return finish();
    if (!side.older) {
        s.sources = s.sources.concat(media);
        mods.store.MediaViewerSourcesStore.setState({ sources: s.sources });
        finish();
        return;
    }
    // Items added in front move everything along, so the viewer has to jump to the same picture's new place. Wait for
    // a moment when nobody is swiping or zoomed in.
    const index = syncer && syncer.index;
    if (!index || !isFn(index.set)) { side.done = true; return finish(); }
    const attempt = () => {
        if (!isLive(s)) return finish();
        const still = Date.now() - s.movedAt >= SETTLE_MS;
        const zoomed = syncer.zoomed && isFn(syncer.zoomed.get) && syncer.zoomed.get();
        if (!still || zoomed) { later(attempt, 150); return; }
        const n = media.length, target = s.index + n;
        const store = mods.store.MediaViewerSourcesStore;
        const revealed = new Set();
        const old = store.getField("userRevealedIndexes");
        if (old && isFn(old.forEach)) old.forEach(i => { revealed.add(typeof i === "number" ? i + n : i); });
        s.sources = media.concat(s.sources);
        s.index = target;
        s.movedAt = Date.now();
        store.setState({ sources: s.sources, userRevealedIndexes: revealed });
        later(() => {
            if (isLive(s)) {
                syncer.index.set(target);
                if (selectThumbnail) selectThumbnail(target);
            }
            finish();
        }, 50); // after the viewer has drawn the longer list: 355.10 won't jump past the end of the old one
    };
    attempt();
}

function onIndex(s, index) {
    if (session !== s || typeof index !== "number") return;
    if (s.index !== index) s.movedAt = Date.now();
    s.index = index;
    if (!isLive(s)) return;
    if (index <= NEAR_END) loadMore(s, s.before);
    if (index >= s.sources.length - 1 - NEAR_END) loadMore(s, s.after);
}

// ---- Hooks ---------------------------------------------------------------------------------------------------------
function widen(props) {
    if (!props || props.onEndReached || !Array.isArray(props.initialSources) || !props.initialSources.length) return null;
    const tapped = props.initialSources;
    const head = first(tapped[0]);
    if (!head || !head.messageId || !head.channelId) return null;
    // Search results and channel media already hold several posts.
    if (tapped.some(s => { const f = first(s); return !f || f.messageId !== head.messageId; })) return null;
    const chat = loaded(head.channelId);
    const at = chat ? chat.all.findIndex(m => m.id === head.messageId) : -1;
    if (at < 0) return null;

    const s = {
        channelId: head.channelId, guildId: head.guildId, movedAt: Date.now(), index: 0, sources: null,
        before: { older: true, cursor: head.messageId, busy: false, done: false },
        after: { older: false, cursor: head.messageId, busy: false, done: false }
    };
    const before = collect(chat.all.slice(0, at).reverse(), s.before, s.guildId, PER_SIDE);
    const after = collect(chat.all.slice(at + 1), s.after, s.guildId, PER_SIDE);
    s.sources = before.concat(tapped, after);
    s.index = before.length + (props.initialIndex || 0);
    session = s;
    syncer = null;
    selectThumbnail = null;
    const original = props.onIndexChange;
    return Object.assign({}, props, {
        initialSources: s.sources,
        initialIndex: s.index,
        onIndexChange: function (index) {
            try { onIndex(s, index); } catch (e) { logger.warn("index change", e); }
            return isFn(original) ? original.apply(this, arguments) : undefined;
        }
    });
}

let syncerHooked = false;
function hookSyncer() {
    if (syncerHooked) return;
    if (!locate(["syncer"])) { logger.warn(missing(["syncer"])); return; }
    syncerHooked = true;
    // Only remembers the viewer's position controls; what the viewer gets back is unchanged.
    patcher.after(mods.syncer, "useMediaViewerSyncer", (args, res) => {
        try {
            if (!res || res === syncer) return;
            syncer = res;
            const original = res.useThumbnailsProps;
            if (!isFn(original)) return;
            res.useThumbnailsProps = function () {
                const strip = original.apply(this, arguments);
                if (strip && isFn(strip.onSelect)) selectThumbnail = strip.onSelect;
                return strip;
            };
        } catch (e) { logger.warn("viewer position", e); }
    });
}

function start(attempt) {
    const needed = ["media", "opener", "store", "messages"];
    if (!locate(needed)) {
        if (attempt < 3) { later(() => start(attempt + 1), 5000); return; }
        logger.error(missing(needed));
        ui.toast("Swipe between posts: " + missing(needed));
        return;
    }
    // "instead" because Bettercord 0.0.11 has no "before".
    patcher.instead(mods.opener, "openMediaModal", (args, original) => {
        let next = null;
        try {
            next = widen(args[0]);
            if (next) hookSyncer();
        } catch (e) {
            next = null;
            logger.error("opening the viewer", e);
        }
        if (!next) session = null;
        return original.apply(null, next ? [next].concat(args.slice(1)) : args);
    });
    logger.info("ready");
}

// Discord is still starting when add-ons run; its modules mustn't be touched in the first seconds.
later(() => start(1), 4000);

onUnload(() => {
    stopped = true;
    session = null;
    timers.forEach(id => clearTimeout(id));
    timers.clear();
});
