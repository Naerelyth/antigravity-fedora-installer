"use strict";
const fs = require("node:fs");
const { hash, locked } = require("../asar-patches/contracts");
module.exports = files => {
    const payload = fs.readFileSync(require.resolve("./payload.js"));
    if (hash(payload) !== "20471c2996927cede638e26f32c4c32b3a163c3986bd22ecceb12a88744a18b3") throw new Error("Settings shadow payload drift");
    return new Map([["dist/preload.js", locked(files.get("dist/preload.js"),
        "1207baab5f9cb914473a6e3292865dcc572970e2358806bfc71c555068035c19", "7639dd5f4e5a4a020fed5037d06928e97c3db0277ea09ebc1e1383ffeedeb9bd",
        source => source + "\n" + payload.toString())]]);
};
