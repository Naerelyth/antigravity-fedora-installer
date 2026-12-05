"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { EventEmitter } = require("node:events");
const { parseArgs } = require("../tools/asar-patches/apply");
const {
    startupColors,
    loadingControlsLayout,
    prepareWindowCorners,
    prepareLoadingView,
    paintedTheme,
    waitForPaintedTheme,
} = require("../tools/startup-appearance/payload");

test("handoff requires the target theme and titlebar or custom controls for two consecutive frames", async () => {
    for (const markerSelector of ['[data-testid="title-menu-bar"]', '[data-testid="custom-window-controls"]']) {
        let callback, deadline, cancelled = false, marker = false, queriedSelector = "";
        const body = { backgroundColor: "default" };
        const context = { clearRect() {}, fillRect() {}, getImageData() { return { data: [this.fillStyle] }; } };
        const page = {
            document: {
                body,
                createElement: () => ({ getContext: () => context }),
                querySelector: selector => { queriedSelector = selector; return marker && selector.includes(markerSelector); },
            },
            getComputedStyle: element => element,
            requestAnimationFrame: fn => { callback = fn; return 1; }, cancelAnimationFrame: () => { cancelled = true; },
            setTimeout: fn => { deadline = fn; return 2; }, clearTimeout() {},
        };
        let result;
        const pending = paintedTheme("custom", 100, page).then(value => { result = value; });
        const frame = async () => { callback(); await Promise.resolve(); };
        await frame(); assert.equal(result, undefined);
        assert.ok(queriedSelector.includes(markerSelector));
        body.backgroundColor = "custom"; await frame(); assert.equal(result, undefined);
        marker = true; await frame(); assert.equal(result, undefined);
        body.backgroundColor = "default"; await frame(); assert.equal(result, undefined);
        body.backgroundColor = "custom"; await frame(); assert.equal(result, undefined);
        await frame(); await pending; assert.equal(result, true); assert.equal(cancelled, true);
        const fallback = paintedTheme("missing", 100, page); deadline(); assert.equal(await fallback, false);
    }
});

test("handoff restores background throttling after success, rejection or close", async () => {
    for (const scenario of ["ready", "rejected", "closed", "unthrottled"]) {
        let destroyed = false; const calls = [];
        const contents = {
            isDestroyed: () => destroyed,
            getBackgroundThrottling: () => scenario !== "unthrottled",
            setBackgroundThrottling: value => calls.push(value),
            executeJavaScript: async () => {
                if (scenario === "closed") destroyed = true;
                if (["rejected", "closed"].includes(scenario)) throw Error("navigation/close");
                return true;
            },
        };
        const warn = console.warn;
        try { console.warn = () => {}; await waitForPaintedTheme(contents, "#123456"); }
        finally { console.warn = warn; }
        assert.deepEqual(calls, scenario === "closed" ? [false] : [false, scenario !== "unthrottled"]);
    }
});

test("startup uses the selected custom seeds, safe defaults and rejects CSS injection", () => {
    const settings = { userSettings: { customThemeSeedsDark: { background: "#24273A", foregroundOverride: "#CAD3F5" },
        customThemeSeedsLight: { background: "#FAF4E5", foregroundOverride: "#435155" } } };
    const mock = { readFileSync: () => JSON.stringify(settings) };
    assert.deepEqual(startupColors("settings", false, mock), { backgroundColor: "#24273A", foregroundColor: "#CAD3F5" });
    assert.deepEqual(startupColors("settings", true, mock), { backgroundColor: "#FAF4E5", foregroundColor: "#435155" });
    settings.userSettings.customThemeSeedsDark.background = "</style><script>bad()</script>";
    assert.equal(startupColors("settings", false, mock).backgroundColor, "#101010");
    assert.deepEqual(startupColors("settings", true, { readFileSync: () => "invalid" }), { backgroundColor: "#F9F9F9", foregroundColor: "#101010" });
});

test("loadingControlsLayout aligns top offset with active titlebar mode and saved zoom level", () => {
    const mockFs = data => ({ existsSync: () => data !== null, readFileSync: () => data });
    assert.deepEqual(loadingControlsLayout("storage", null, mockFs(null)), { controlsTop: 1, controlsZoom: 1 });
    assert.deepEqual(loadingControlsLayout("storage", null, mockFs("not-json")), { controlsTop: 1, controlsZoom: 1 });
    assert.deepEqual(
        loadingControlsLayout("storage", null, mockFs(JSON.stringify({ "windows-titlebar-redesign": "true", zoomLevel: "1" }))),
        { controlsTop: 11, controlsZoom: 1.2 },
    );
    assert.deepEqual(
        loadingControlsLayout("storage", null, mockFs(JSON.stringify({
            "windows-titlebar-redesign": "true",
            "jetski.developer.customFlagOverrides": JSON.stringify({ "windows-titlebar-redesign": false }),
            zoomLevel: "-1",
        }))),
        { controlsTop: 1, controlsZoom: Math.pow(1.2, -1) },
    );
    assert.deepEqual(
        loadingControlsLayout("storage", null, mockFs(JSON.stringify({
            "windows-titlebar-redesign": false,
            "jetski.developer.customFlagOverrides": JSON.stringify({ "windows-titlebar-redesign": true }),
            zoomLevel: "0.5",
        }))),
        { controlsTop: 11, controlsZoom: Math.pow(1.2, 0.5) },
    );
    // Clamps extreme zoom levels and rejects non-numeric / injection strings.
    assert.equal(loadingControlsLayout("storage", null, mockFs(JSON.stringify({ zoomLevel: "100" }))).controlsZoom, 5);
    assert.equal(loadingControlsLayout("storage", null, mockFs(JSON.stringify({ zoomLevel: "-100" }))).controlsZoom, 0.25);
    for (const badZoom of ["", "   ", "1;color:red", "Infinity", "NaN", null, true, {}]) {
        assert.equal(loadingControlsLayout("storage", null, mockFs(JSON.stringify({ zoomLevel: badZoom }))).controlsZoom, 1);
    }
    // Prefers storageManager.getItemsSync() and falls back to disk if it throws.
    assert.deepEqual(
        loadingControlsLayout("storage", { getItemsSync: () => ({ "windows-titlebar-redesign": true, zoomLevel: "0" }) }, mockFs(null)),
        { controlsTop: 11, controlsZoom: 1 },
    );
    assert.deepEqual(
        loadingControlsLayout("storage", { getItemsSync: () => { throw new Error("boom"); } },
            mockFs(JSON.stringify({ "windows-titlebar-redesign": true }))),
        { controlsTop: 11, controlsZoom: 1 },
    );
});

test("loading follows system colors before and after load, respects fixed modes and removes listeners", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "startup-theme-"));
    try {
        const settingsPath = path.join(dir, "config.json"), nativeTheme = new EventEmitter();
        const settings = { userSettings: { themeMode: "INHERIT", customThemeSeedsLight: { background: "#faf4e5", foregroundOverride: "#435155" },
            customThemeSeedsDark: { background: "#24273a", foregroundOverride: "#cad3f5" } } };
        fs.writeFileSync(settingsPath, JSON.stringify(settings));
        const win = new EventEmitter(), contents = new EventEmitter(); let closed = false;
        Object.assign(win, { isMaximized: () => false, isFullScreen: () => false });
        const scripts = [], palettes = [], backgrounds = [];
        Object.assign(contents, { isDestroyed: () => closed, close: () => { closed = true; },
            executeJavaScript: async script => { scripts.push(script); } });
        const view = { webContents: contents, setBorderRadius() {}, setBackgroundColor: color => backgrounds.push(color) };
        const dispose = prepareLoadingView(win, view, "#24273a", { nativeTheme, settingsPath,
            foregroundColor: "#cad3f5", updateControls: colors => palettes.push(colors) });
        nativeTheme.shouldUseDarkColors = false; nativeTheme.emit("updated");
        assert.equal(dispose.backgroundColor, "#faf4e5"); assert.equal(scripts.length, 0);
        contents.emit("did-finish-load"); await Promise.resolve();
        assert.match(scripts.at(-1), /#faf4e5/); assert.match(scripts.at(-1), /#435155/);
        nativeTheme.shouldUseDarkColors = true; nativeTheme.emit("updated");
        assert.equal(backgrounds.at(-1), "#24273a"); assert.equal(palettes.at(-1).foregroundColor, "#cad3f5");
        assert.match(scripts.at(-1), /#24273a/);
        settings.userSettings.themeMode = "DARK"; fs.writeFileSync(settingsPath, JSON.stringify(settings));
        const calls = scripts.length; nativeTheme.shouldUseDarkColors = false; nativeTheme.emit("updated");
        assert.equal(scripts.length, calls); assert.equal(dispose.backgroundColor, "#24273a");
        dispose(); assert.equal(nativeTheme.listenerCount("updated"), 0);
        nativeTheme.emit("updated"); assert.equal(scripts.length, calls);

        // Omitting updateControls must not throw when system theme updates.
        settings.userSettings.themeMode = "INHERIT"; fs.writeFileSync(settingsPath, JSON.stringify(settings));
        const win2 = new EventEmitter(), contents2 = new EventEmitter();
        Object.assign(win2, { isMaximized: () => false, isFullScreen: () => false });
        Object.assign(contents2, { isDestroyed: () => false, close() {}, executeJavaScript: async () => {} });
        const dispose2 = prepareLoadingView(win2, { webContents: contents2, setBorderRadius() {}, setBackgroundColor() {} },
            "#24273a", { nativeTheme, settingsPath, foregroundColor: "#cad3f5" });
        assert.doesNotThrow(() => nativeTheme.emit("updated"));
        assert.equal(dispose2.backgroundColor, "#faf4e5");
        dispose2();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("theme handoff rechecks a target changed during renderer readiness", async () => {
    let color = "#24273a"; const scripts = [], throttle = [];
    await waitForPaintedTheme({ isDestroyed: () => false, getBackgroundThrottling: () => true,
        setBackgroundThrottling: value => throttle.push(value), executeJavaScript: async script => {
            scripts.push(script); if (scripts.length === 1) color = "#faf4e5"; return true;
        } }, () => color);
    assert.equal(scripts.length, 2); assert.match(scripts[0], /#24273a/); assert.match(scripts[1], /#faf4e5/);
    assert.deepEqual(throttle, [false, true]);
});

test("persistent window layers retain matching corners after loading view disposal", () => {
    const win = new EventEmitter(); let maximized = false, full = false;
    win.isMaximized = () => maximized; win.isFullScreen = () => full;
    const views = Array.from({ length: 2 }, () => ({ setBorderRadius(value) { this.radius = value; } }));
    prepareWindowCorners(win, views);
    const check = radius => views.forEach(view => assert.equal(view.radius, radius));
    check(8);
    const disposeLoading = prepareLoadingView(win, { setBackgroundColor() {}, setBorderRadius() {},
        webContents: { isDestroyed: () => false, close() {} } }, "#101010");
    disposeLoading();
    maximized = true; win.emit("maximize"); check(0);
    maximized = false; win.emit("unmaximize"); check(8);
    full = true; win.emit("enter-full-screen"); check(0);
    full = false; win.emit("leave-full-screen"); check(8);
    win.emit("closed"); assert.equal(win.eventNames().length, 0);
});

test("loading view rounds normal windows, squares maximized/fullscreen, cleans up", () => {
    const win = new EventEmitter(); let maximized = false, full = false, radius, closed = 0;
    win.isMaximized = () => maximized; win.isFullScreen = () => full;
    const view = { setBackgroundColor: value => assert.equal(value, "#24273A"), setBorderRadius: value => { radius = value; },
        webContents: { isDestroyed: () => closed > 0, close: () => closed++ } };
    const dispose = prepareLoadingView(win, view, "#24273A");
    assert.equal(radius, 8);
    maximized = true; win.emit("maximize"); assert.equal(radius, 0);
    maximized = false; win.emit("unmaximize"); assert.equal(radius, 8);
    full = true; win.emit("enter-full-screen"); assert.equal(radius, 0);
    full = false; win.emit("leave-full-screen"); assert.equal(radius, 8);
    delete view.webContents; // Electron clears this getter after destruction.
    win.emit("closed"); dispose(); assert.equal(closed, 1); assert.equal(win.eventNames().length, 0);
});

test("CLI argument parser accepts --icon with optional patch selection and rejects unknown flags", () => {
    assert.deepEqual(parseArgs(["in.asar", "out.asar"]),
        { input: "in.asar", output: "out.asar", names: undefined, options: {} });
    assert.deepEqual(parseArgs(["in.asar", "out.asar", "--icon", "assets/icon.png"]),
        { input: "in.asar", output: "out.asar", names: undefined, options: { icon: "assets/icon.png" } });
    assert.deepEqual(parseArgs(["--icon", "assets/icon.png", "in.asar", "out.asar", "startup-appearance"]),
        { input: "in.asar", output: "out.asar", names: ["startup-appearance"], options: { icon: "assets/icon.png" } });
    assert.throws(() => parseArgs(["in.asar"]), /Usage:/);
    assert.throws(() => parseArgs(["in.asar", "out.asar", "--icon"]), /requires a PNG path/);
    assert.throws(() => parseArgs(["in.asar", "out.asar", "--force"]), /Unknown option/);
});
