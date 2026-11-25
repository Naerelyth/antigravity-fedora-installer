"use strict";
const fs = require("node:fs");
const { hash, locked } = require("../asar-patches/contracts");
module.exports = files => {
    const payload = fs.readFileSync(require.resolve("./payload.js"));
    if (hash(payload) !== "20471c2996927cede638e26f32c4c32b3a163c3986bd22ecceb12a88744a18b3") throw new Error("Settings shadow payload drift");
    return new Map([["dist/preload.js", locked(files.get("dist/preload.js"),
        "6265b61602e28437e5214d65cec3d32fff443ab600c7b3109f4761c37dce3de2", "d1aaac4771491967f86c1091cc4726768fc91f075ad18951ba53b4147e7b864b",
        source => source + "\n" + payload.toString())]]);
};
