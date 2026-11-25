"use strict";
const fs = require("node:fs");
const { hash, locked } = require("../asar-patches/contracts");
module.exports = files => {
    const payload = fs.readFileSync(require.resolve("./payload.js"));
    if (hash(payload) !== "20471c2996927cede638e26f32c4c32b3a163c3986bd22ecceb12a88744a18b3") throw new Error("Settings shadow payload drift");
    return new Map([["dist/preload.js", locked(files.get("dist/preload.js"),
        "bbc6cab57d4270b95292f66a4d9a2ccaf3e9c6614fe6d51d97e2bcaa407ce894", "353663d89ee1f36df74c476d7220c3ac7c23192e053104fc20c1305600316a70",
        source => source + "\n" + payload.toString())]]);
};
