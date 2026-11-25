"use strict";
const fs = require("node:fs");
const { hash, locked, replaceOnce } = require("../asar-patches/contracts");
module.exports = files => {
    const payload = fs.readFileSync(require.resolve("./payload.js"));
    if (hash(payload) !== "fb6544a49dd694e7df0b6e1d67567d1e07094f8873f765c7fd9cf19e131cc3f5") throw new Error("Startup appearance payload drift");
    const existing = files.get("dist/startupAppearance.js");
    if (existing && !existing.equals(payload)) throw new Error("Existing startup appearance payload drift");
    const utils = locked(files.get("dist/utils.js"),
        "7cc702ab74972850375aaca1e69f21739d54df311291e9e002a250c815e96ab5", "0b7954beb58b4ad8c61578e9fa54e672c6047332c71d000d9c6ee834c2091113", source => {
            source = replaceOnce(source, 'const loadingOverlay_1 = require("./loadingOverlay");',
                'const loadingOverlay_1 = require("./loadingOverlay");\nconst startupAppearance_1 = require("./startupAppearance");');
            source = replaceOnce(source,
                "    const backgroundColor = isLight ? '#FAFAFA' : '#131313';\n    const foregroundColor = isLight ? '#383A42' : '#FAFAFA';",
                "    const { backgroundColor, foregroundColor } = startupAppearance_1.startupColors((0, paths_1.getSettingsPbPath)(), isLight);");
            source = replaceOnce(source, "        baseWin.contentView.addChildView(hubWcv);",
                "        baseWin.contentView.addChildView(hubWcv);\n        startupAppearance_1.prepareWindowCorners(baseWin, curtainView ? [curtainView, hubWcv] : [hubWcv]);");
            return replaceOnce(source,
                "(0, loadingOverlay_1.attachLoadingOverlay)(win, foregroundColor, backgroundColor);",
                "(0, loadingOverlay_1.attachLoadingOverlay)(win, foregroundColor, backgroundColor, {\n        waitForHubTheme: builtInBrowser,\n        settingsPath: (0, paths_1.getSettingsPbPath)(),\n        nativeTheme: electron_1.nativeTheme,\n        updateControls: colors => { if (!customWindowControls) (0, windowControls_1.updateWindowControls)(win, { symbolColor: colors.foregroundColor }); },\n    });");
        });
    const loading = locked(files.get("dist/loadingOverlay.js"),
        "a4b2cc2ae9e73c81fcec511dee72d60f0d8cb1ba1f02a6170896bb595267bb1f", "fd31e7b63ea52488f1455b1debe376fe00769365986e7a622a1cdbb6d11731af", source => {
            source = replaceOnce(source, 'const electron_1 = require("electron");',
                'const electron_1 = require("electron");\nconst startupAppearance_1 = require("./startupAppearance");');
            source = replaceOnce(source, "function attachLoadingOverlay(win, foregroundColor, backgroundColor) {",
                "function attachLoadingOverlay(win, foregroundColor, backgroundColor, appearanceOptions) {");
            source = replaceOnce(source, "    const html = getLoadingHtml(foregroundColor, backgroundColor);",
                "    const disposeAppearance = startupAppearance_1.prepareLoadingView(win, view, backgroundColor, { foregroundColor, ...appearanceOptions });\n    const html = getLoadingHtml(foregroundColor, backgroundColor);");
            // On Wayland, window resize can precede native content layout and
            // still report the old size. Follow the parent's completed layout.
            source = replaceOnce(source, "const [width, height] = win.getContentSize();",
                "const { width, height } = win.contentView.getBounds();");
            source = replaceOnce(source, "win.on('resize', updateBounds);",
                "win.contentView.on('bounds-changed', updateBounds);");
            source = replaceOnce(source, "    const cleanupOverlay = () => {",
                "    const onLoaded = async () => {\n        if (appearanceOptions?.waitForHubTheme !== false) {\n            await startupAppearance_1.waitForPaintedTheme(hubContents, () => disposeAppearance.backgroundColor ?? backgroundColor);\n        }\n        cleanupOverlay();\n    };\n    const cleanupOverlay = () => {");
            source = replaceOnce(source, "        cleanedUp = true;",
                "        cleanedUp = true;\n        disposeAppearance();");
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
