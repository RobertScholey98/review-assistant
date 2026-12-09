// Preloaded with --require into a run that must never touch the electron package. Its first require can download the
// binary and print to stdout, so a headless CLI that loads it breaks the JSON it prints.
const Module = require("node:module");

const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") throw new Error("this run loaded the electron package");
  return load.call(this, request, ...rest);
};
