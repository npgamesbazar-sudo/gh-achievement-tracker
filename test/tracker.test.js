const test = require("node:test");
const assert = require("node:assert");
const { tierFor } = require("../tracker.js");
test("below first tier", () => {
  assert.deepStrictEqual(tierFor("Pull Shark", 1), { value: 1, reached: 0, next: 2, remaining: 1 });
});
test("bronze reached, silver next", () => {
  assert.deepStrictEqual(tierFor("Pull Shark", 12), { value: 12, reached: 2, next: 16, remaining: 4 });
});
test("top tier", () => {
  assert.deepStrictEqual(tierFor("Starstruck", 5000), { value: 5000, reached: 4096, next: null, remaining: 0 });
});
