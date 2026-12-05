#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { readArchive, patchArchive } = require("./archive");
const { hash } = require("./contracts");

const SEMVER_RE = /^\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

const patches = {
    "settings-shadow": require("../settings-shadow/patch"),
    "startup-appearance": require("../startup-appearance/patch"),
};

function readPngIcon(iconPath) {
    const resolved = path.resolve(iconPath);
    const bytes = fs.readFileSync(resolved);
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
        throw new Error("Replacement icon must be a PNG file");
    }
    return bytes;
}

function applyPatches(input, output, selection = Object.keys(patches), options = {}) {
    if (selection && !Array.isArray(selection) && typeof selection === "object") {
        options = selection;
        selection = Object.keys(patches);
    }
    const names = selection ?? Object.keys(patches);
    if (!names.length || names.some(name => !Object.hasOwn(patches, name))) {
        throw new Error("Unknown or empty patch selection");
    }
    const inputPath = path.resolve(input);
    const outputPath = path.resolve(output);
    // New output only: never overwrite input, aliases, or existing build results.
    if (inputPath === outputPath) {
        throw new Error("Refusing to overwrite the source ASAR; choose a new output path");
    }
    if (!fs.existsSync(inputPath)) {
        throw new Error(`Input ASAR does not exist: ${inputPath}`);
    }
    const inputStat = fs.statSync(inputPath);
    let outputLstat = null;
    try { outputLstat = fs.lstatSync(outputPath); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    if (outputLstat) {
        if (fs.existsSync(outputPath)) {
            const outputStat = fs.statSync(outputPath);
            if (inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino) {
                throw new Error("Refusing to overwrite the source ASAR through a symlink or hardlink alias");
            }
        }
        throw new Error("Choose a new output path");
    }
    const icon = options.icon ? readPngIcon(options.icon) : null;
    const archive = readArchive(inputPath), files = new Map();
    function walk(directory, prefix = "") {
        for (const [name, entry] of Object.entries(directory.files || {})) {
            const filename = prefix + name;
            if (entry.files) walk(entry, filename + "/");
            else if (!entry.unpacked && !entry.link) files.set(filename, archive.extractFile(filename));
        }
    }
    walk(archive.header);
    const metadata = JSON.parse(files.get("package.json"));
    if (metadata.name !== "antigravity" || typeof metadata.version !== "string" || !SEMVER_RE.test(metadata.version)) {
        throw new Error(`Unsupported Antigravity metadata: ${metadata.name}@${metadata.version}`);
    }
    const changes = new Map();
    for (const name of names) {
        for (const [filename, content] of patches[name](files)) {
            if (!files.get(filename)?.equals(content)) changes.set(filename, content);
            files.set(filename, content);
        }
    }
    if (icon) {
        if (!files.has("icon.png")) throw new Error("ASAR entry not found: icon.png");
        if (!files.get("icon.png").equals(icon)) changes.set("icon.png", icon);
        files.set("icon.png", icon);
    }
    const result = patchArchive(archive, changes);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const temp = fs.mkdtempSync(path.join(path.dirname(outputPath), ".asar-patches-"));
    try {
        const staged = path.join(temp, "app.asar");
        // Keep the no-op copy's file mode as well as its byte identity.
        if (changes.size === 0) fs.copyFileSync(inputPath, staged);
        else fs.writeFileSync(staged, result);
        const check = readArchive(staged);
        for (const [filename, content] of files) {
            if (!check.extractFile(filename).equals(content)) throw new Error(`Verification failed: ${filename}`);
        }
        // Exclusive creation also rejects dangling symlinks and racing outputs.
        fs.copyFileSync(staged, outputPath, fs.constants.COPYFILE_EXCL);
    }
    finally { fs.rmSync(temp, { recursive: true, force: true }); }
    return {
        version: metadata.version,
        patches: names,
        iconReplaced: Boolean(icon),
        changedFiles: [...changes.keys()],
        inputSha256: hash(archive.buffer),
        outputSha256: hash(result),
    };
}

function parseArgs(argv) {
    let icon;
    const positional = [];
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg === "--icon") {
            icon = argv[++index];
            if (!icon || icon.startsWith("--")) throw new Error("--icon requires a PNG path");
        }
        else if (arg.startsWith("--")) throw new Error(`Unknown option: ${arg}`);
        else positional.push(arg);
    }
    const [input, output, ...names] = positional;
    if (!input || !output) {
        throw new Error("Usage: apply.js INPUT OUTPUT [--icon ICON.PNG] [settings-shadow startup-appearance]");
    }
    return { input, output, names: names.length ? names : undefined, options: icon ? { icon } : {} };
}

if (require.main === module) {
    try {
        const { input, output, names, options } = parseArgs(process.argv.slice(2));
        console.log(JSON.stringify(applyPatches(input, output, names, options), null, 2));
    }
    catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { applyPatches, parseArgs };
