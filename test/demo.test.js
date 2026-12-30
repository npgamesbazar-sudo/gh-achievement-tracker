"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const demo = require("../docs/app.js");

test("demo tier progress is inside the current tier", () => {
  assert.deepEqual(demo.tierFor("Pull Shark", 66), {
    value: 66, level: "bronze", next: 128, remaining: 62, percent: 45,
  });
  assert.equal(demo.tierFor("Pull Shark", 0).level, "none yet");
  assert.equal(demo.tierFor("Starstruck", 5000).next, null);
  assert.equal(demo.tierFor("Starstruck", 5000).percent, 100);
});

test("demo username validation matches GitHub logins", () => {
  assert.equal(demo.validateUsername("octocat"), "octocat");
  assert.throws(() => demo.validateUsername("-bad"), /valid GitHub username/);
  assert.throws(() => demo.validateUsername("bad--name"), /valid GitHub username/);
  assert.throws(() => demo.validateUsername("a".repeat(40)), /valid GitHub username/);
});

test("demo best repo excludes forks", () => {
  const { best, checked } = demo.bestRepo([
    { full_name: "u/fork", fork: true, stargazers_count: 999 },
    { full_name: "u/own", fork: false, stargazers_count: 20 },
    { full_name: "u/small", fork: false, stargazers_count: 3 },
  ]);
  assert.equal(best.full_name, "u/own");
  assert.equal(checked, 2);
});

test("demo pagination only follows the GitHub API", () => {
  assert.equal(
    demo.parseNextLink('<https://api.github.com/users/u/repos?page=2>; rel="next"'),
    "https://api.github.com/users/u/repos?page=2"
  );
  assert.equal(demo.parseNextLink('<https://example.com/x>; rel="next"'), null);
  assert.equal(demo.parseNextLink(null), null);
});

function fakeResponse(body, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: async () => body,
  };
}

test("demo loadReport uses search count and paged repos, no token", async () => {
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push({ url, headers: options.headers });
    if (url.includes("/search/issues")) {
      assert.match(decodeURIComponent(url), /author:octocat type:pr is:merged/);
      return fakeResponse({ total_count: 66, incomplete_results: false });
    }
    if (url.includes("page=2")) {
      return fakeResponse([{ full_name: "octocat/big", fork: false, stargazers_count: 20 }]);
    }
    return fakeResponse(
      [{ full_name: "octocat/fork", fork: true, stargazers_count: 500 }],
      { headers: { link: '<https://api.github.com/users/octocat/repos?page=2>; rel="next"' } }
    );
  };
  const report = await demo.loadReport("octocat", fetchImpl);
  assert.equal(report.pullShark.value, 66);
  assert.equal(report.pullShark.remaining, 62);
  assert.equal(report.starstruck.value, 20);
  assert.equal(report.bestRepo, "octocat/big");
  assert.equal(report.reposChecked, 1);
  for (const call of seen) {
    assert.equal(call.headers.Authorization, undefined);
    assert.ok(call.url.startsWith("https://api.github.com/"));
  }
});

test("demo loadReport explains rate limit and missing user", async () => {
  const limited = async () => fakeResponse({}, { status: 403, headers: { "x-ratelimit-remaining": "0" } });
  await assert.rejects(() => demo.loadReport("octocat", limited), /rate limit/);
  const missing = async () => fakeResponse({}, { status: 404 });
  await assert.rejects(() => demo.loadReport("octocat", missing), /not found/);
});

test("demo page has SEO basics and honest unknown cards", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "docs", "index.html"), "utf8");
  assert.match(html, /<title>GitHub Achievements Tracker/);
  assert.match(html, /name="description"/);
  assert.match(html, /rel="canonical" href="https:\/\/npgamesbazar-sudo\.github\.io\/gh-achievement-tracker\/"/);
  const js = fs.readFileSync(path.join(__dirname, "..", "docs", "app.js"), "utf8");
  assert.match(js, /unknownCard\("Galaxy Brain"/);
  assert.match(js, /unknownCard\("Pair Extraordinaire"/);
  assert.doesNotMatch(html + js, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
});
