"use strict";
const fs = require("node:fs");
const { hash, locked, replaceOnce } = require("../asar-patches/contracts");

const PAYLOAD_SHA256 = "f0ee2317e655830136347352fd2ca87f6632212944c555b03bef17b9f86c1028";
const UTILS_ORIGINAL = "161ed3ca46b1728c5b27a8af5798c63dd4b09862e7575bad83111d01c56cee67";
const UTILS_PATCHED = "090d8045c56a784aa1aa7d3e9e01ed43125e54f271dbcabd8ebdc072a9a7f0a6";
const LOADING_ORIGINAL = "a3af1746f03286f0ccc57f94d51cad341847b7d999e65805e87ada52e20e0ba1";
const LOADING_PATCHED = "dce5fe29262f3f3267c80f6a9eb658d5756a0258a0f91f36fc885f380a840c75";

module.exports = files => {
    const payload = fs.readFileSync(require.resolve("./payload.js"));
    if (hash(payload) !== PAYLOAD_SHA256) throw new Error("Startup appearance payload drift");
    const existing = files.get("dist/startupAppearance.js");
    if (existing && !existing.equals(payload)) throw new Error("Existing startup appearance payload drift");
    const utilsInput = files.get("dist/utils.js");
    const loadingInput = files.get("dist/loadingOverlay.js");
    const utilsPatched = Boolean(utilsInput && hash(utilsInput) === UTILS_PATCHED);
    const loadingPatched = Boolean(loadingInput && hash(loadingInput) === LOADING_PATCHED);
    if (utilsPatched !== loadingPatched) throw new Error("Mixed startup-appearance patch state");
    if (Boolean(existing) !== utilsPatched) {
        throw new Error(utilsPatched
            ? "Patched archive is missing dist/startupAppearance.js"
            : "Unpatched archive unexpectedly contains dist/startupAppearance.js");
    }
    const utils = locked(utilsInput, UTILS_ORIGINAL, UTILS_PATCHED, source => {
        source = replaceOnce(source, 'const loadingOverlay_1 = require("./loadingOverlay");',
            'const loadingOverlay_1 = require("./loadingOverlay");\nconst startupAppearance_1 = require("./startupAppearance");');
        source = replaceOnce(source,
            "    const backgroundColor = isLight ? '#FAFAFA' : '#131313';\n    const foregroundColor = isLight ? '#383A42' : '#FAFAFA';",
            "    const { backgroundColor, foregroundColor } = startupAppearance_1.startupColors((0, paths_1.getSettingsPbPath)(), isLight);");
        source = replaceOnce(source, "        baseWin.contentView.addChildView(hubWcv);",
            "        baseWin.contentView.addChildView(hubWcv);\n        startupAppearance_1.prepareWindowCorners(baseWin, curtainView ? [curtainView, hubWcv] : [hubWcv]);");
        return replaceOnce(source,
            "    (0, loadingOverlay_1.attachLoadingOverlay)(win, foregroundColor, backgroundColor, {\n        customWindowControls,\n    });",
            "    (0, loadingOverlay_1.attachLoadingOverlay)(win, foregroundColor, backgroundColor, {\n        customWindowControls,\n        ...startupAppearance_1.loadingControlsLayout((0, paths_1.getAppStoragePath)(), storageManager),\n        waitForHubTheme: builtInBrowser,\n        settingsPath: (0, paths_1.getSettingsPbPath)(),\n        nativeTheme: electron_1.nativeTheme,\n        updateControls: colors => { if (!isMacOS() && !customWindowControls && !win.isDestroyed?.()) win.setTitleBarOverlay?.({ color: colors.backgroundColor, symbolColor: colors.foregroundColor }); },\n    });");
    });
    const loading = locked(loadingInput, LOADING_ORIGINAL, LOADING_PATCHED, source => {
        source = replaceOnce(source, 'const electron_1 = require("electron");',
            'const electron_1 = require("electron");\nconst startupAppearance_1 = require("./startupAppearance");');
        // Align loading-screen custom window buttons with the active titlebar layout
        // (1px top in default 30px Linux menu bar, 11px under windows-titlebar-redesign),
        // match saved Hub zoomLevel, and inherit body color so INHERIT theme switches update buttons.
        source = replaceOnce(source,
`function windowControlsHtml(foregroundColor, token) {
    const style = \`
  .window-controls {
    position: fixed;
    top: 11px;
    right: 8px;
    display: flex;
    gap: 2px;
  }
  .window-controls a {
    width: 28px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    color: \${foregroundColor};
    opacity: 0.8;
    cursor: default;
    -webkit-app-region: no-drag;
    /* A little pointer movement mustn't start a link drag instead of a click. */
    -webkit-user-drag: none;
  }
  .window-controls a:hover {
    opacity: 1;
    background: color-mix(in srgb, \${foregroundColor} 10%, transparent);
  }`,
`function windowControlsHtml(foregroundColor, token, options = {}) {
    const top = Number.isFinite(options.controlsTop) && options.controlsTop >= 0 ? options.controlsTop : 1;
    const zoom = Number.isFinite(options.controlsZoom) ? Math.min(5, Math.max(0.25, options.controlsZoom)) : 1;
    const zoomRule = zoom !== 1 ? \`\\n    transform: scale(\${zoom});\\n    transform-origin: top right;\` : '';
    const style = \`
  .window-controls {
    position: fixed;
    top: \${top * zoom}px;
    right: \${8 * zoom}px;
    display: flex;
    gap: 2px;\${zoomRule}
  }
  .window-controls a {
    width: 28px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    color: inherit;
    opacity: 0.8;
    cursor: default;
    -webkit-app-region: no-drag;
    /* A little pointer movement mustn't start a link drag instead of a click. */
    -webkit-user-drag: none;
  }
  .window-controls a:hover {
    opacity: 1;
    background: color-mix(in srgb, currentColor 10%, transparent);
  }`);
        source = replaceOnce(source,
`function getLoadingHtml(foregroundColor, backgroundColor, controlsToken) {
    const controls = controlsToken
        ? windowControlsHtml(foregroundColor, controlsToken)
        : { style: '', markup: '' };`,
`function getLoadingHtml(foregroundColor, backgroundColor, controlsToken, options) {
    const controls = controlsToken
        ? windowControlsHtml(foregroundColor, controlsToken, options)
        : { style: '', markup: '' };`);
        source = replaceOnce(source, "    const html = getLoadingHtml(foregroundColor, backgroundColor, token);",
            "    const disposeAppearance = startupAppearance_1.prepareLoadingView(win, view, backgroundColor, { foregroundColor, ...options });\n    const html = getLoadingHtml(foregroundColor, backgroundColor, token, options);");
        // On Wayland, window resize can precede native content layout and
        // still report the old size. Follow the parent's completed layout.
        source = replaceOnce(source, "const [width, height] = win.getContentSize();",
            "const { width, height } = win.contentView.getBounds();");
        source = replaceOnce(source, "win.on('resize', updateBounds);",
            "win.contentView.on('bounds-changed', updateBounds);");
        source = replaceOnce(source, "    const cleanupOverlay = () => {",
            "    const onLoaded = async () => {\n        if (options?.waitForHubTheme !== false) {\n            await startupAppearance_1.waitForPaintedTheme(hubContents, () => disposeAppearance.backgroundColor ?? backgroundColor);\n        }\n        cleanupOverlay();\n    };\n    const cleanupOverlay = () => {");
        source = replaceOnce(source,
            "        cleanedUp = true;\n        view.webContents.off?.('will-navigate', onWillNavigate);",
            "        cleanedUp = true;\n        view.webContents?.off?.('will-navigate', onWillNavigate);\n        disposeAppearance();");
        source = replaceOnce(source, "win.off?.('resize', updateBounds);",
            "win.contentView.off('bounds-changed', updateBounds);");
        source = replaceOnce(source, "hubContents?.once('did-finish-load', cleanupOverlay);",
            "hubContents?.once('did-finish-load', onLoaded);");
        source = replaceOnce(source, "hubContents?.off?.('did-finish-load', cleanupOverlay);",
            "hubContents?.off?.('did-finish-load', onLoaded);");
        // prepareLoadingView owns disposal and retains a stable contents
        // reference. Electron clears view.webContents after it is closed.
        return replaceOnce(source,
            "        if (!view.webContents?.isDestroyed?.()) {\n            view.webContents.close?.();\n        }\n",
            "");
    });
    return new Map([["dist/utils.js", utils], ["dist/loadingOverlay.js", loading], ["dist/startupAppearance.js", payload]]);
};
