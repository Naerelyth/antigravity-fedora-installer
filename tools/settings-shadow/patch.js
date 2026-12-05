"use strict";
const fs = require("node:fs");
const { hash, locked } = require("../asar-patches/contracts");
module.exports = files => {
    const payload = fs.readFileSync(require.resolve("./payload.js"));
    if (hash(payload) !== "20471c2996927cede638e26f32c4c32b3a163c3986bd22ecceb12a88744a18b3") throw new Error("Settings shadow payload drift");
    return new Map([["dist/preload.js", locked(files.get("dist/preload.js"),
        "abd8d90687c5a680a4e7955b766720be6413ca9847d8aee7dbb8ba83fbcb83d9", "4f4f0a64f70e509ce0efb77690668060db0a78e3cd3ecd8dab854b2adbd3334c",
        source => source + "\n" + payload.toString())]]);
};
