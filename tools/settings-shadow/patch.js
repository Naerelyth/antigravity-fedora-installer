"use strict";
const fs = require("node:fs");
const { hash, locked } = require("../asar-patches/contracts");
module.exports = files => {
    const payload = fs.readFileSync(require.resolve("./payload.js"));
    if (hash(payload) !== "20471c2996927cede638e26f32c4c32b3a163c3986bd22ecceb12a88744a18b3") throw new Error("Settings shadow payload drift");
    return new Map([["dist/preload.js", locked(files.get("dist/preload.js"),
        "8a721d7b3c9bd225a8f61e337a8ac769779ac1f56463d850d101eaf5aa1e1888", "0d127ce70d16de5025e2ef070f29327979aa06976e4ac0c126750aee54b0ac6f",
        source => source + "\n" + payload.toString())]]);
};
