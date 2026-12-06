// Proves the ESM build loads from CommonJS via require() (Node >= 22.12 supports require(esm)).
const kit = require("../dist/index.js");
const names = Object.keys(kit).sort();
if (!names.includes("resolveBuyer") || !names.includes("sendReceiptOnce") || !names.includes("handleCheckoutEmail")) {
  console.error("require() worked but the expected export is missing:", names);
  process.exit(1);
}
console.log(`cjs: require() ok, ${names.length} exports`);
