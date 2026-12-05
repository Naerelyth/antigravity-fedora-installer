"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { EventEmitter } = require("node:events");
const vm = require("node:vm");
const { readArchive, encodeAsarHeader } = require("../tools/asar-patches/archive");
const { applyPatches } = require("../tools/asar-patches/apply");
const startupAppearance = require("../tools/startup-appearance/payload");

const sourceAsar = process.env.ANTIGRAVITY_TEST_ASAR;
assert.ok(sourceAsar && fs.existsSync(sourceAsar),
    "Set ANTIGRAVITY_TEST_ASAR to a compatible original app.asar, or run npm test from the repository root");

function replaceFixtureEntry(input, output, filename, content) {
    const archive = readArchive(input);
    const header = structuredClone(archive.header);
    const payload = archive.buffer.subarray(8 + archive.headerSize);
    const segments = filename.split("/");
    let directory = header;
    for (const segment of segments.slice(0, -1)) directory = directory.files[segment];
    const bytes = Buffer.from(content);
    directory.files[segments.at(-1)] = { size: bytes.length, offset: String(payload.length) };
    fs.writeFileSync(output, Buffer.concat([encodeAsarHeader(header), payload, bytes]));
}

test("patches are independent, replace icon, preserve untouched files, reject drift and are byte-idempotent", async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "appearance-test-"));
    try {
        const icon = path.resolve(__dirname, "../assets/icon.png");
        const original = fs.readFileSync(sourceAsar), archive = readArchive(sourceAsar);
        const shadow = path.join(temp, "shadow.asar");
        const startup = path.join(temp, "startup.asar");
        const both = path.join(temp, "both.asar");
        const again = path.join(temp, "again.asar");

        assert.deepEqual(applyPatches(sourceAsar, shadow, ["settings-shadow"]).changedFiles, ["dist/preload.js"]);
        assert.deepEqual(applyPatches(sourceAsar, startup, ["startup-appearance"]).changedFiles,
            ["dist/utils.js", "dist/loadingOverlay.js", "dist/startupAppearance.js"]);

        const report = applyPatches(shadow, both, ["startup-appearance"], { icon });
        assert.equal(report.iconReplaced, true);
        assert.deepEqual(report.changedFiles, ["dist/utils.js", "dist/loadingOverlay.js", "dist/startupAppearance.js", "icon.png"]);

        fs.chmodSync(both, 0o600);
        const rerun = applyPatches(both, again, undefined, { icon });
        assert.deepEqual(rerun.changedFiles, []);
        assert.deepEqual(fs.readFileSync(both), fs.readFileSync(again));
        assert.equal(fs.statSync(again).mode & 0o777, fs.statSync(both).mode & 0o777);

        const result = readArchive(both);
        assert.deepEqual(result.extractFile("icon.png"), fs.readFileSync(icon));
        await checkLoadingLayout(result.extractFile("dist/loadingOverlay.js").toString());
        await checkLoadingClose(result.extractFile("dist/loadingOverlay.js").toString());

        const allowed = new Set(["icon.png", "dist/preload.js", "dist/utils.js", "dist/loadingOverlay.js", "dist/startupAppearance.js"]);
        function check(dir, prefix = "") {
            for (const [name, entry] of Object.entries(dir.files)) {
                const filename = prefix + name;
                if (entry.files) check(entry, filename + "/");
                else if (!entry.unpacked && !entry.link && !allowed.has(filename)) {
                    assert.deepEqual(result.extractFile(filename), archive.extractFile(filename), filename);
                }
            }
        }
        check(archive.header);
        assert.deepEqual(fs.readFileSync(sourceAsar), original);

        // Reject drift in each locked target without creating output.
        for (const target of ["dist/preload.js", "dist/utils.js", "dist/loadingOverlay.js"]) {
            const bad = path.join(temp, `bad-${path.basename(target)}.asar`);
            const rejected = path.join(temp, `rejected-${path.basename(target)}.asar`);
            const drifted = Buffer.concat([archive.extractFile(target), Buffer.from("\n")]);
            replaceFixtureEntry(sourceAsar, bad, target, drifted);
            assert.throws(() => applyPatches(bad, rejected), /SHA-256/);
            assert.equal(fs.existsSync(rejected), false);
        }

        // Reject mixed half-patched startup-appearance archive.
        const mixed = path.join(temp, "mixed.asar");
        const mixedRejected = path.join(temp, "mixed-rejected.asar");
        replaceFixtureEntry(both, mixed, "dist/loadingOverlay.js", archive.extractFile("dist/loadingOverlay.js"));
        assert.throws(() => applyPatches(mixed, mixedRejected), /Mixed startup-appearance patch state/);
        assert.equal(fs.existsSync(mixedRejected), false);

        // Reject unknown / empty patch selection and non-PNG icons without producing output.
        const rejected = path.join(temp, "rejected.asar");
        assert.throws(() => applyPatches(sourceAsar, rejected, ["unknown"]), /Unknown/);
        assert.throws(() => applyPatches(sourceAsar, rejected, []), /Unknown or empty/);
        assert.throws(() => applyPatches(sourceAsar, rejected, { icon: __filename }), /must be a PNG/);
        assert.equal(fs.existsSync(rejected), false);
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test("reads newer versions, validates metadata, and preserves unrelated upstream code byte-for-byte", () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "antigravity-upgrade-"));
    try {
        const newer = path.join(temp, "newer.asar");
        const patched = path.join(temp, "patched.asar");
        const badMeta = path.join(temp, "bad-meta.asar");
        const rejected = path.join(temp, "rejected.asar");
        const archive = readArchive(sourceAsar);
        const metadata = JSON.parse(archive.extractFile("package.json"));
        metadata.version = "99.1.0";
        replaceFixtureEntry(sourceAsar, newer, "package.json", JSON.stringify(metadata));
        assert.equal(applyPatches(newer, patched).version, "99.1.0");

        metadata.version = "invalid version!";
        replaceFixtureEntry(sourceAsar, badMeta, "package.json", JSON.stringify(metadata));
        assert.throws(() => applyPatches(badMeta, rejected), /Unsupported Antigravity metadata/);
        assert.equal(fs.existsSync(rejected), false);

        const result = readArchive(patched);
        // Verify untouched upstream modules remain byte-identical.
        for (const untouched of ["dist/ipcHandlers.js", "dist/hubZoom.js", "dist/customWindowControls.js"]) {
            assert.deepEqual(result.extractFile(untouched), archive.extractFile(untouched), untouched);
        }
        // Verify unrelated sections inside patched modules remain byte-identical.
        for (const [file, start, end] of [
            ["dist/utils.js", "    const wslBadge =", "    const windowOptions ="],
            ["dist/utils.js", "        webPreferences: {", "\n    };"],
            ["dist/utils.js", "    // `BaseWindow` does not mirror", "    hubContents.setWindowOpenHandler"],
            ["dist/preload.js", "    getPathForFile:", "    setTitleBarOverlay:"],
            ["dist/preload.js", "    showContextMenu:", null],
        ]) {
            const orig = archive.extractFile(file).toString();
            const begin = orig.indexOf(start);
            const finish = end === null ? orig.length : orig.indexOf(end, begin);
            assert.ok(begin >= 0 && finish > begin, `${file}: upstream section exists`);
            assert.ok(result.extractFile(file).toString().includes(orig.slice(begin, finish)), `${file}: upstream section preserved`);
        }
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test("refuses source overwrite directly, via symlink/hardlink alias, or onto existing/dangling outputs", () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "antigravity-alias-"));
    try {
        const source = path.join(temp, "source.asar");
        const symlink = path.join(temp, "input-symlink.asar");
        const hardlink = path.join(temp, "input-hardlink.asar");
        const existing = path.join(temp, "existing.asar");
        const dangling = path.join(temp, "dangling.asar");
        const output = path.join(temp, "output.asar");
        fs.copyFileSync(sourceAsar, source);
        fs.symlinkSync(source, symlink);
        fs.linkSync(source, hardlink);
        fs.writeFileSync(existing, "existing");
        fs.symlinkSync(path.join(temp, "missing.asar"), dangling);
        const legacyTemp = `${output}.tmp-${process.pid}`;
        fs.symlinkSync(source, legacyTemp);
        const before = crypto.createHash("sha256").update(fs.readFileSync(source)).digest("hex");

        assert.throws(() => applyPatches(source, source), /Refusing to overwrite/);
        assert.throws(() => applyPatches(symlink, source), /symlink or hardlink alias/);
        assert.throws(() => applyPatches(source, hardlink), /symlink or hardlink alias/);
        assert.throws(() => applyPatches(source, existing), /new output path/);
        assert.throws(() => applyPatches(source, dangling), /new output path/);

        // Pre-planted legacy temporary symlink is ignored because staging uses mkdtempSync.
        applyPatches(source, output);
        assert.equal(crypto.createHash("sha256").update(fs.readFileSync(source)).digest("hex"), before);
        assert.equal(fs.lstatSync(legacyTemp).isSymbolicLink(), true);
        assert.equal(fs.readFileSync(existing, "utf8"), "existing");
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test("apply.js contains no host-specific output paths", () => {
    const source = fs.readFileSync(path.join(__dirname, "../tools/asar-patches/apply.js"), "utf8");
    assert.doesNotMatch(source, /antigravity-asar\./);
    assert.doesNotMatch(source, /Antigravity-x64\/resources\/app\.asar/);
});

test("actual createWindow aligns custom loading buttons, zoom, corners and INHERIT theme sync across modes", () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "create-window-"));
    try {
        const patchedPath = path.join(temp, "patched.asar");
        applyPatches(sourceAsar, patchedPath, ["startup-appearance"]);
        const patched = readArchive(patchedPath);
        const utilsSource = patched.extractFile("dist/utils.js").toString();
        const loadingSource = patched.extractFile("dist/loadingOverlay.js").toString();
        const debugSource = patched.extractFile("dist/debugConsole.js").toString();
        const settingsPath = path.join(temp, "settings.json");

        const scenarios = [
            { customEnabled: true, redesign: false, zoomLevel: "0", expectedTop: "top: 1px;", expectedRight: "right: 8px;", hasTransform: false },
            { customEnabled: true, redesign: true, zoomLevel: "0", expectedTop: "top: 11px;", expectedRight: "right: 8px;", hasTransform: false },
            { customEnabled: true, redesign: false, zoomLevel: "1", expectedTop: "top: 1.2px;", expectedRight: "right: 9.6px;", hasTransform: true },
            { customEnabled: false, redesign: false, zoomLevel: "0", expectedTop: null, expectedRight: null, hasTransform: false },
        ];

        for (const scenario of scenarios) {
            fs.writeFileSync(settingsPath, JSON.stringify({
                userSettings: {
                    themeMode: "INHERIT",
                    customThemeSeedsLight: { background: "#FAF4E5", foregroundOverride: "#435155" },
                    customThemeSeedsDark: { background: "#24273A", foregroundOverride: "#CAD3F5" },
                },
            }));
            const nativeTheme = new EventEmitter();
            nativeTheme.shouldUseDarkColors = true;

            class Window extends EventEmitter {
                constructor(options) {
                    super();
                    this.options = options;
                    this.overlayCalls = [];
                    this.views = [];
                    this.contentView = Object.assign(new EventEmitter(), {
                        getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
                        addChildView: view => this.views.push(view),
                        removeChildView() {},
                    });
                    this.webContents = new EventEmitter();
                    this.webContents.getZoomFactor = () => 1;
                    this.webContents.setWindowOpenHandler = () => {};
                }
                setTitleBarOverlay(options) {
                    if (this.options.titleBarOverlay === false) throw new Error("TitleBarOverlay is disabled");
                    this.overlayCalls.push(options);
                }
                isDestroyed() { return false; }
                isMaximized() { return false; }
                isFullScreen() { return false; }
                loadURL() { return Promise.resolve(); }
                getContentSize() { return [800, 600]; }
            }
            class MockView {
                constructor(options) {
                    this.options = options;
                    this.radii = [];
                    this.backgrounds = [];
                    this.scripts = [];
                    this.webContents = Object.assign(new EventEmitter(), {
                        loadURL: url => {
                            this.html = url.startsWith("data:text/html;charset")
                                ? decodeURIComponent(url.split(",").slice(1).join(","))
                                : url;
                            return Promise.resolve();
                        },
                        executeJavaScript: async script => { this.scripts.push(script); },
                        setWindowOpenHandler() {},
                        isDestroyed: () => false,
                        close: () => { this.webContents = undefined; },
                        getZoomFactor: () => 1,
                    });
                }
                setBackgroundColor(c) { this.backgrounds.push(c); }
                setBorderRadius(r) { this.radii.push(r); }
                setBounds() {}
            }
            const electron = {
                nativeTheme, BaseWindow: Window, BrowserWindow: Window, WebContentsView: MockView,
                app: { getName: () => "test", isPackaged: true },
            };
            const loadingExports = {};
            vm.runInNewContext(loadingSource, {
                exports: loadingExports, URL, require: id => {
                    if (id === "crypto") return crypto;
                    if (id === "electron") return electron;
                    if (id === "./utils") return { getHubWebContents: win => win.webContents };
                    assert.equal(id, "./startupAppearance");
                    return startupAppearance;
                },
            });
            const debugConsole = {};
            vm.runInNewContext(debugSource, { exports: debugConsole, require: () => electron });
            const storageItems = {
                "enable-custom-window-controls": scenario.customEnabled,
                "jetski.developer.customFlagOverrides": JSON.stringify({ "windows-titlebar-redesign": scenario.redesign }),
                zoomLevel: scenario.zoomLevel,
            };
            const storageManager = {
                getItemsSync: () => storageItems,
                getItems: async () => storageItems,
                updateItems: async () => {},
            };
            const exports = {};
            vm.runInNewContext(utilsSource, {
                exports, __dirname, process: { platform: "linux", env: {} }, console, URL,
                require: id => {
                    if (id === "electron") return electron;
                    if (id === "./constants") return { CUSTOM_WINDOW_CONTROLS_FLAG: "enable-custom-window-controls", WCV_THREE_LAYER_STACK_FLAG: "enable-wcv-three-layer-stack", CUSTOM_FLAG_OVERRIDES_STORAGE_KEY: "jetski.developer.customFlagOverrides" };
                    if (id === "./windowState") return { DEFAULT_TITLE_BAR_OVERLAY_HEIGHT: 30, resolveInitialWindowState: () => ({ width: 800, height: 600 }), trackWindowState() {} };
                    if (id === "./startupAppearance") return startupAppearance;
                    if (id === "./debugConsole") return debugConsole;
                    if (id === "path") return path;
                    if (id === "fs") return fs;
                    if (id === "./paths") return { getSettingsPbPath: () => settingsPath, getAppStoragePath: () => path.join(temp, "missing-storage.json") };
                    if (id === "./wsl") return { getActiveWslDistro: () => undefined };
                    if (id === "./keybindings") return { registerKeybindings() {} };
                    if (id === "./computer/previewViewers") return { registerPreviewViewer() {} };
                    if (id === "./remote/windowBackends") return { isLocalAppWindow: () => true };
                    if (id === "./customWindowControls") return { CUSTOM_WINDOW_CONTROLS_ARG: "--agy-custom-window-controls=1", forwardMaximizedState() {} };
                    if (id === "./mcpAppViews") return { MCP_APP_VIEWS_ARG: "--agy-mcp-app-views=1", installMcpAppViewAttachPolicy() {} };
                    if (id === "./browserStream/captureWindow") return { disposeCaptureWindow() {} };
                    if (id === "./loadingOverlay") return loadingExports;
                    return {};
                },
            });

            const win = exports.createWindow("https://localhost/", storageManager);
            const [curtainView, hubView, loadingView] = win.views;
            assert.equal(curtainView.radii.at(-1), 8);
            assert.equal(hubView.radii.at(-1), 8);
            assert.equal(loadingView.radii.at(-1), 8);
            assert.equal(loadingView.backgrounds[0], "#24273A");
            assert.match(loadingView.html, /background:\s*#24273A;/);
            assert.match(loadingView.html, /color:\s*#CAD3F5;/);

            if (scenario.customEnabled) {
                assert.equal(win.options.titleBarOverlay, false);
                assert.ok(loadingView.html.includes(scenario.expectedTop), `missing ${scenario.expectedTop}`);
                assert.ok(loadingView.html.includes(scenario.expectedRight), `missing ${scenario.expectedRight}`);
                assert.equal(loadingView.html.includes("transform: scale("), scenario.hasTransform);
                assert.match(loadingView.html, /\.window-controls a \{[^}]*color: inherit;/);
                assert.match(loadingView.html, /color-mix\(in srgb, currentColor 10%, transparent\)/);
            } else {
                assert.deepEqual({ ...win.options.titleBarOverlay }, { color: "#24273A", symbolColor: "#CAD3F5", height: 30 });
                assert.equal(loadingView.html.includes(".window-controls"), false);
            }

            // Live system theme flip during splash must sync loading page AND native fallback (never throwing on custom mode).
            loadingView.webContents.emit("did-finish-load");
            nativeTheme.shouldUseDarkColors = false;
            assert.doesNotThrow(() => nativeTheme.emit("updated"));
            assert.equal(loadingView.backgrounds.at(-1), "#FAF4E5");
            assert.match(loadingView.scripts.at(-1), /#FAF4E5/);
            assert.match(loadingView.scripts.at(-1), /#435155/);
            if (scenario.customEnabled) {
                assert.equal(win.overlayCalls.length, 0);
            } else {
                assert.deepEqual({ ...win.overlayCalls.at(-1) }, { color: "#FAF4E5", symbolColor: "#435155" });
            }

            assert.doesNotThrow(() => win.emit("closed"));
            assert.equal(win.contentView.listenerCount("bounds-changed"), 0);
            assert.equal(nativeTheme.listenerCount("updated"), 0);
        }
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

// Run the actual transformed module, including subscription and handoff cleanup.
async function checkLoadingLayout(source) {
    const win = new EventEmitter(), root = new EventEmitter();
    let bounds = { x: 0, y: 0, width: 1400, height: 900 }, child, closed = false, releaseTheme;
    const themeReady = new Promise(resolve => { releaseTheme = resolve; });
    Object.assign(root, {
        getBounds: () => bounds,
        addChildView: view => { child = view; },
        removeChildView: view => assert.equal(view, child),
    });
    Object.assign(win, {
        contentView: root, webContents: new EventEmitter(), isDestroyed: () => false,
        getContentSize: () => [1400, 900], // Stale during the native resize event.
    });
    class WebContentsView {
        webContents = { loadURL: async () => {} };
        setBounds(value) { this.bounds = { ...value }; }
    }
    const exports = {};
    vm.runInNewContext(source, { exports, URL, require: name => {
        if (name === "crypto") return crypto;
        if (name === "electron") return { WebContentsView };
        if (name === "./utils") return { getHubWebContents: () => win.webContents };
        assert.equal(name, "./startupAppearance");
        return { prepareLoadingView: () => () => { closed = true; }, waitForPaintedTheme: () => themeReady };
    } });
    exports.attachLoadingOverlay(win, "#cccccc", "#101010");
    assert.deepEqual(child.bounds, bounds);
    assert.equal(root.listenerCount("bounds-changed"), 1);
    assert.equal(win.listenerCount("resize"), 0);
    for (const [width, height] of [[1024, 768], [801, 601], [1444, 781], [640, 480]]) {
        win.emit("resize"); // Upstream observed this before the new layout.
        bounds = { x: 0, y: 0, width, height };
        root.emit("bounds-changed");
        assert.deepEqual(child.bounds, bounds);
    }
    win.webContents.emit("did-finish-load");
    await new Promise(setImmediate);
    assert.equal(closed, false, "upstream cleanup must wait for the actual Hub theme");
    assert.equal(root.listenerCount("bounds-changed"), 1);
    releaseTheme();
    await new Promise(setImmediate); // Drain the async listener's VM-realm promises.
    assert.equal(root.listenerCount("bounds-changed"), 0);
    assert.equal(closed, true);
    bounds = { ...bounds, width: 900 };
    root.emit("bounds-changed");
    assert.equal(child.bounds.width, 640, "removed loading view must stop tracking layout");
    win.emit("closed"); // Upstream close cleanup remains idempotent after handoff.
}

// Model Electron clearing WebContentsView.webContents after contents destruction.
// Exercise the real appearance disposer together with the transformed upstream.
async function checkLoadingClose(source) {
    for (const phase of ["before-load", "waiting-theme", "after-handoff", "ssh-handoff"]) {
        const win = new EventEmitter(), root = new EventEmitter();
        let child, destroyed = false, closes = 0, releaseTheme;
        const ready = new Promise(resolve => { releaseTheme = resolve; });
        Object.assign(win, { contentView: root, webContents: new EventEmitter(),
            isDestroyed: () => destroyed, isMaximized: () => false, isFullScreen: () => false });
        Object.assign(root, { getBounds: () => ({ width: 800, height: 600 }),
            addChildView: view => { child = view; }, removeChildView() {} });
        class WebContentsView {
            constructor() {
                this.webContents = Object.assign(new EventEmitter(), { loadURL: async () => {}, isDestroyed: () => closes > 0,
                    close: () => { closes++; this.webContents = undefined; } });
            }
            setBounds() {} setBackgroundColor() {} setBorderRadius() {}
        }
        const exports = {};
        vm.runInNewContext(source, { exports, URL, require: name => {
            if (name === "crypto") return crypto;
            if (name === "electron") return { WebContentsView };
            if (name === "./utils") return { getHubWebContents: () => win.webContents };
            assert.equal(name, "./startupAppearance");
            return { prepareLoadingView: startupAppearance.prepareLoadingView, waitForPaintedTheme: () => ready };
        } });
        exports.attachLoadingOverlay(win, "#cccccc", "#101010", { customWindowControls: true, waitForHubTheme: phase !== "ssh-handoff" });
        if (phase !== "before-load") win.webContents.emit("did-finish-load");
        if (phase === "ssh-handoff") assert.equal(closes, 1, "SSH pages hand off at document load");
        if (phase === "after-handoff") { releaseTheme(); await new Promise(setImmediate); }
        destroyed = true;
        assert.doesNotThrow(() => win.emit("closed"), phase);
        releaseTheme(); await new Promise(setImmediate);
        assert.equal(closes, 1, `${phase}: loading contents must close exactly once`);
        assert.equal(child.webContents, undefined);
        assert.equal(win.webContents.listenerCount("did-finish-load"), 0);
    }
}
