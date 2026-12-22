// @name Download location
// @description Choose where saved media goes: ask every time, or always one folder you pick. Set it in Bettercord Hub.
// @author the-nelsonator
// @version 1.3.2

// A Bettercord "Custom & local add-on" (not a Morphe patch). See README.md in this folder.
const { metro, patcher, storage, ui, onUnload } = bettercord;
// Older Bettercord versions (0.0.11) give add-ons no logger.
const logger = bettercord.logger || { info() {}, warn() {}, error() {} };

const MAX_BYTES = 64 * 1024 * 1024; // the file passes through memory on its way to the picker

const timers = new Set();
const listeners = new Set();
let stopped = false;
let queue = Promise.resolve();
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
    http: { ids: [1287, 1286, 1285], test: m => m.HTTP && isFn(m.HTTP.get) },
    react: { ids: [19, 19, 19], test: m => isFn(m.useState) && isFn(m.useEffect) && isFn(m.createElement) },
    media: { ids: [8921, 8868, 8633], test: m => isFn(m.downloadMediaAssetWithContentType) && isFn(m.flattenSource) },
    picker: { ids: [11025, 10762, 11113], test: m => isFn(m.saveDocuments) && !!m.errorCodes },
    files: { ids: [1149, 1148, 1149], test: m => m.default && isFn(m.default.writeFile) && isFn(m.default.removeFile) },
    config: { ids: [16566, 16092, 17062], test: m => m.SETTING_RENDERER_CONFIG && !!m.SETTING_RENDERER_CONFIG.BETTERCORD_HUB },
    rowIcon: { ids: [6869, 6213, 7455], test: m => !!m.TableRowIcon },
    icon: { ids: [5973, 5803, 6025], test: m => !!m.DownloadIcon }
};
function load(key, build) {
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

// ---- The setting ---------------------------------------------------------------------------------------------------
// mode: "ask" or "folder". folder: a path such as /storage/emulated/0/Download/Discord, or "" (then it still asks).
// Bettercord 0.0.11 has no storage for add-ons, so there the setting is kept in a small file of its own.
const SETTING_FILE = "addon-download-location.json";
const setting = { mode: "ask", folder: "" };
let problem = ""; // why the last picked folder wasn't accepted, shown on its row

function apply(saved) {
    setting.folder = saved && typeof saved.folder === "string" ? saved.folder : "";
    setting.mode = saved && saved.mode === "folder" ? "folder" : "ask";
    redrawRows();
}
function redrawRows() {
    listeners.forEach(fn => { try { fn({}); } catch (_) { /* the row is gone */ } });
}
function refuse(why) {
    problem = why;
    ui.toast(why);
    redrawRows();
}
if (storage) apply({ mode: storage.get("mode", "ask"), folder: storage.get("folder", "") });

function change(mode, folder) {
    apply({ mode, folder });
    if (storage) { storage.set("mode", setting.mode); storage.set("folder", setting.folder); }
    else if (locate(["files"])) Promise.resolve()
        .then(() => mods.files.default.writeFile("documents", SETTING_FILE, JSON.stringify(setting), "utf8"))
        .catch(e => logger.warn("couldn't keep the setting", e));
}
function directory(name) {
    const files = mods.files.default;
    const constants = isFn(files.getConstants) ? files.getConstants() : files;
    return String(constants[name] || "").replace(/\/$/, "");
}
function restore() {
    if (storage || !locate(["files"])) return;
    const files = mods.files.default, path = directory("DocumentsDirPath") + "/" + SETTING_FILE;
    Promise.resolve(files.fileExists(path))
        .then(exists => exists ? files.readFile(path, "utf8") : null)
        .then(text => { if (text) apply(JSON.parse(text)); })
        .catch(e => logger.warn("couldn't read the setting", e));
}

// ---- One fixed folder ----------------------------------------------------------------------------------------------
// Discord's writeFile takes a path inside its own cache folder. "../" leads from there to shared storage, where Android
// decides what an app may create: pictures and videos in folders such as Download, Documents, Pictures and DCIM.
// Extra "../" at the top do nothing, so their number only has to be large enough.
const fromCache = path => "../".repeat(directory("CacheDirPath").split("/").length + 2) + path.replace(/^\//, "");
const shownFolder = path => path.replace(/^\/storage\/emulated\/\d+\/?/, "").replace(/^\/storage\//, "") || path;

// The folder picker answers with an address such as content://com.android.externalstorage.documents/tree/primary%3APictures
function folderPath(uri) {
    const m = /^content:\/\/([^/]+)\/tree\/([^/?#]+)/.exec(String(uri || ""));
    if (!m) return "";
    let id = "";
    try { id = decodeURIComponent(m[2]); } catch (_) { return ""; }
    let path = "";
    if (/^raw:\/storage\//.test(id)) path = id.slice(4);
    else if (m[1] === "com.android.externalstorage.documents") {
        const at = id.indexOf(":"), volume = id.slice(0, at), rest = id.slice(at + 1);
        if (at < 1) return "";
        path = (volume === "primary" ? "/storage/emulated/0/" : volume === "home" ? "/storage/emulated/0/Documents/" : "/storage/" + volume + "/") + rest;
    }
    return path.split("/").indexOf("..") >= 0 ? "" : path.replace(/\/+$/, "");
}
// Rejects unless the file is really there afterwards.
function writeTo(path, base64) {
    const files = mods.files.default;
    return Promise.resolve()
        .then(() => files.writeFile("cache", fromCache(path), base64, "base64"))
        .then(() => files.fileExists(path))
        .then(exists => { if (!exists) throw new Error("the file isn't there"); });
}
// Some folders take only pictures or only videos, so both are tried.
function tryFolder(folder) {
    const files = mods.files.default, name = folder + "/discord-folder-test-" + Date.now();
    const one = path => writeTo(path, "dGVzdA==").then(() => files.removeFile("cache", fromCache(path)));
    return one(name + ".jpg").then(() => one(name + ".mp4"));
}
// The top folders where Android lets any app create both pictures and videos.
const OPEN_FOLDERS = ["Download", "Documents", "Pictures", "DCIM"];
function whyRefused(folder, e) {
    const top = folder.replace(/^\/storage\/(emulated\/\d+|[^/]+)\/?/, "").split("/")[0];
    // Android's own reason comes after the path: "/data/…/a.jpg: open failed: EPERM (Operation not permitted)"
    const reason = String(e && e.message || "no reason given").replace(/^\/.*?: /, "").slice(0, 100);
    return (OPEN_FOLDERS.indexOf(top) < 0 ? "Pick a folder inside " + OPEN_FOLDERS.join(", ") + " instead" : "Reason") + " (" + reason + ")";
}
let picking = false;
function pickFolder() {
    if (picking) return;
    if (!locate(["picker", "files"]) || !isFn(mods.picker.pickDirectory)) { ui.toast("The folder picker isn't available"); return; }
    picking = true;
    Promise.resolve()
        .then(() => mods.picker.pickDirectory({ requestLongTermAccess: false }))
        .then(picked => {
            const folder = folderPath(picked && picked.uri);
            if (!folder) { refuse("That isn't a folder on this phone or its SD card"); return undefined; }
            return tryFolder(folder).then(() => {
                problem = "";
                change("folder", folder);
                ui.toast("Downloads will go to " + shownFolder(folder));
            }, e => {
                logger.warn("folder refused", e);
                refuse("Discord can't save to " + shownFolder(folder) + ". " + whyRefused(folder, e));
            });
        })
        .catch(e => { if (!isCancel(e)) { logger.warn("folder picker", e); refuse("Couldn't open the folder picker"); } })
        .then(() => { picking = false; });
}

// ---- Saving through Android's "Save as" screen ---------------------------------------------------------------------
const EXTENSIONS = {
    "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif",
    "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "audio/ogg": "ogg", "audio/mpeg": "mp3"
};
const cleanMime = v => String(v || "").split(";")[0].trim().toLowerCase();

function fileNameFor(url, mime) {
    let name = String(url).split(/[?#]/)[0].split("/").pop() || "";
    try { name = decodeURIComponent(name); } catch (_) { /* keep it as it is */ }
    name = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").replace(/^\.+/, "").slice(-120) || "discord-media";
    if (!/\.[a-z0-9]{2,5}$/i.test(name) && EXTENSIONS[mime]) name += "." + EXTENSIONS[mime];
    return name;
}
function toBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const text = String(reader.result || ""), comma = text.indexOf(",");
            if (comma < 0) reject(new Error("empty file")); else resolve(text.slice(comma + 1));
        };
        reader.onerror = () => reject(reader.error || new Error("couldn't read the file"));
        reader.readAsDataURL(blob);
    });
}
function isCancel(e) {
    const codes = mods.picker.errorCodes;
    return !!e && (e.code === codes.OPERATION_CANCELED || /cancel/i.test(String(e.code || e.message || "")));
}
function sizeOf(url) {
    return fetch(url, { method: "HEAD" })
        .then(r => Number(r.headers && r.headers.get("content-length")) || 0)
        .catch(() => 0);
}

// Resolves to the file's contents as base64, and its type.
function download(url, contentType) {
    let mime = cleanMime(contentType);
    return sizeOf(url)
        .then(size => {
            if (size > MAX_BYTES) throw new Error("too large");
            return fetch(url);
        })
        .then(r => {
            if (!r.ok) throw new Error("HTTP " + r.status);
            if (!mime) mime = cleanMime(r.headers && r.headers.get("content-type"));
            return r.blob();
        })
        .then(blob => {
            const free = () => { try { if (isFn(blob.close)) blob.close(); } catch (_) { /* already gone */ } };
            if (blob.size > MAX_BYTES) { free(); throw new Error("too large"); }
            return toBase64(blob).then(text => { free(); return text; }, e => { free(); throw e; });
        })
        .then(text => ({ text, mime }));
}

// Both resolve to "saved" or "cancelled", and reject when it couldn't be done this way.
function saveToFolder(url, contentType, folder) {
    const files = mods.files.default;
    return download(url, contentType).then(({ text, mime }) => {
        const name = fileNameFor(url, mime), dot = name.lastIndexOf(".");
        const named = extra => folder + "/" + (dot > 0 ? name.slice(0, dot) + extra + name.slice(dot) : name + extra);
        // Never writes over a file that's already there.
        const free = n => files.fileExists(named(n ? " (" + n + ")" : "")).then(taken =>
            !taken ? named(n ? " (" + n + ")" : "") : n < 50 ? free(n + 1) : named("-" + Date.now()));
        // Android can hide a file another app made, and then refuses its name.
        return free(0).then(path => writeTo(path, text)).catch(() => writeTo(named("-" + Date.now()), text));
    }).then(() => "saved");
}
function saveAs(url, contentType) {
    const files = mods.files.default, dir = directory("CacheDirPath");
    if (!dir) return Promise.reject(new Error("no cache folder"));
    const temp = "download-location-" + Date.now() + ".tmp";
    let written = false;
    const cleanup = () => {
        if (written) Promise.resolve().then(() => files.removeFile("cache", temp)).catch(() => {});
    };
    return download(url, contentType)
        .then(({ text, mime }) => {
            written = true;
            return Promise.resolve(files.writeFile("cache", temp, text, "base64")).then(() => mods.picker.saveDocuments({
                sourceUris: ["file://" + dir + "/" + temp],
                fileName: fileNameFor(url, mime),
                mimeType: mime || "application/octet-stream",
                copy: true
            }));
        })
        .then(result => {
            const one = Array.isArray(result) ? result[0] : result;
            if (one && one.error) throw new Error(String(one.error));
            return "saved";
        })
        .catch(e => { if (isCancel(e)) return "cancelled"; throw e; })
        .then(v => { cleanup(); return v; }, e => { cleanup(); throw e; });
}

function hookDownloads() {
    const handler = contentTypeAt => (args, original) => {
        const url = args[0];
        if (typeof url !== "string" || !/^https?:/i.test(url)) return original.apply(null, args);
        const type = contentTypeAt === null ? "" : args[contentTypeAt];
        const folder = setting.mode === "folder" ? setting.folder : "";
        ui.toast(folder ? "Downloading…" : "Preparing download…");
        // One at a time: Android shows one "Save as" screen, and two files could otherwise claim the same name.
        const job = queue.then(() => folder ? saveToFolder(url, type, folder) : saveAs(url, type));
        queue = job.catch(() => {});
        return job.then(outcome => {
            if (outcome === "saved") { ui.toast(folder ? "Saved to " + shownFolder(folder) : "Saved"); return true; }
            // Discord's message menu says "Saved" as soon as this settles, so a cancelled save never does.
            return contentTypeAt === null ? false : new Promise(() => {});
        }, e => {
            logger.warn("using Discord's download", e);
            ui.toast((e && e.message === "too large" ? "Too large for the add-on" : folder ? "Couldn't save to " + shownFolder(folder) : "Couldn't ask where to save") + ": using Discord's own download");
            return original.apply(null, args);
        });
    };
    patcher.instead(mods.media, "downloadMediaAssetWithContentType", handler(2));
    patcher.instead(mods.media, "downloadMediaAsset", handler(null));
}

// ---- The row in Bettercord Hub ------------------------------------------------------------------------------------
// Passes its props on: the group tells each row whether it's the first or last one.
function SettingRow(props) {
    const React = mods.react;
    const redraw = React.useState(null)[1];
    React.useEffect(() => {
        listeners.add(redraw);
        return () => { listeners.delete(redraw); };
    }, []);
    const { Row, which } = props, rest = Object.assign({}, props);
    delete rest.Row;
    delete rest.which;
    const icon = locate(["rowIcon", "icon"]) ? React.createElement(mods.rowIcon.TableRowIcon, { IconComponent: mods.icon.DownloadIcon }) : undefined;
    const fixed = setting.mode === "folder";
    return React.createElement(Row, Object.assign(rest, { icon }, which === "mode" ? {
        label: "Download location",
        subLabel: !fixed ? "Ask every time · Tap to use a specified location" : setting.folder ? "Specified location · Tap to ask every time" : "Specified location · Asks until you pick a folder below",
        onPress: () => { change(fixed ? "ask" : "folder", setting.folder); }
    } : {
        label: "Specified location",
        subLabel: (problem ? problem + " · " : "") + (setting.folder ? shownFolder(setting.folder) + " · Tap to change" : "None yet · Tap to pick a folder"),
        onPress: pickFolder
    }));
}

// Copies the page's elements down to the System group ("sys" in 0.0.11, "sys-drawer" later) and adds the rows above "Restart Discord now".
// Returns the same element when the group isn't in it.
function addRow(node) {
    const React = mods.react;
    if (Array.isArray(node)) {
        let changed = false;
        const next = node.map(n => { const m = addRow(n); if (m !== n) changed = true; return m; });
        return changed ? next : node;
    }
    if (!node || typeof node !== "object" || !node.props) return node;
    const children = node.props.children;
    if ((node.key === "sys" || node.key === "sys-drawer") && Array.isArray(children)) {
        const at = children.findIndex(c => c && c.key === "restart");
        if (at < 0) return node;
        const next = children.slice();
        const Row = children[at].type;
        next.splice(at, 0, React.createElement(SettingRow, { key: "download-location", Row, which: "mode" }), React.createElement(SettingRow, { key: "download-folder", Row, which: "folder" }));
        return React.cloneElement(node, null, ...next);
    }
    if (!children || typeof children !== "object") return node;
    const next = addRow(children);
    if (next === children) return node;
    return Array.isArray(next) ? React.cloneElement(node, null, ...next) : React.cloneElement(node, null, next);
}

function hookHub() {
    const screen = mods.config.SETTING_RENDERER_CONFIG.BETTERCORD_HUB.screen;
    let Page = null, Wrapped = null, told = false;
    // The same component every time, or the page would start over on each redraw.
    patcher.after(screen, "getComponent", (args, Original) => {
        if (typeof Original !== "function" || Original.prototype && Original.prototype.isReactComponent) return undefined;
        if (Original !== Page) {
            Page = Original;
            Wrapped = function BettercordHubWithDownloadLocation(props) {
                const page = Original(props);
                if (stopped) return page;
                try {
                    const next = addRow(page);
                    if (next === page && page && !told) { told = true; ui.toast("Download location: this Bettercord Hub has no System section to use"); }
                    return next;
                } catch (e) { logger.warn("hub row", e); return page; }
            };
        }
        return Wrapped;
    });
}

function start(attempt) {
    // Separate, so one missing part doesn't stop the other from working.
    const forDownloads = ["media", "picker", "files"], forHub = ["react", "config"];
    if (!start.downloads && locate(forDownloads)) { start.downloads = true; restore(); hookDownloads(); }
    if (!start.hub && locate(forHub)) { start.hub = true; hookHub(); }
    if (start.downloads && start.hub) { logger.info("ready"); return; }
    if (attempt < 3) { later(() => start(attempt + 1), 5000); return; }
    const problem = missing((start.downloads ? [] : forDownloads).concat(start.hub ? [] : forHub));
    logger.error(problem);
    ui.toast("Download location: " + problem);
}

// Discord is still starting when add-ons run; its modules mustn't be touched in the first seconds.
later(() => start(1), 4000);

onUnload(() => {
    stopped = true;
    timers.forEach(id => clearTimeout(id));
    timers.clear();
    listeners.clear();
});
