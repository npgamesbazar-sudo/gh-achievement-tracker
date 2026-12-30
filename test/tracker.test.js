const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { tierFor, validateUsername, validateManual, redact, parseLinkHeader, Cache, GitHubClient, report, toMarkdown, parseArgs } = require("../tracker.js");

function fakeRes(status, body, headers = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (map.has(name.toLowerCase()) ? map.get(name.toLowerCase()) : null) },
    json: async () => body,
  };
}
const noSleep = async () => {};

test("below first tier", () => {
  const t = tierFor("Pull Shark", 1);
  assert.strictEqual(t.value, 1);
  assert.strictEqual(t.reached, 0);
  assert.strictEqual(t.level, "none");
  assert.strictEqual(t.next, 2);
  assert.strictEqual(t.remaining, 1);
});

test("bronze reached, silver next", () => {
  const t = tierFor("Pull Shark", 12);
  assert.strictEqual(t.level, "base");
  assert.strictEqual(t.next, 16);
  assert.strictEqual(t.remaining, 4);
  assert.strictEqual(tierFor("Pull Shark", 65).level, "bronze");
  assert.strictEqual(tierFor("Pull Shark", 65).next, 128);
});

test("top tier", () => {
  const t = tierFor("Starstruck", 5000);
  assert.strictEqual(t.level, "gold");
  assert.strictEqual(t.next, null);
  assert.strictEqual(t.remaining, 0);
});

test("tierFor rejects bad input", () => {
  assert.throws(() => tierFor("Nope", 1));
  assert.throws(() => tierFor("Pull Shark", -1));
  assert.throws(() => tierFor("Pull Shark", 1.5));
});

test("username validation", () => {
  assert.strictEqual(validateUsername("npgamesbazar-sudo"), "npgamesbazar-sudo");
  for (const bad of ["", "-abc", "abc-", "a--b", "a b", "a/b", "../etc", "x".repeat(40), "user?admin=1"]) {
    assert.throws(() => validateUsername(bad), /Invalid GitHub username/, bad);
  }
});

test("manual counts are validated", () => {
  assert.deepStrictEqual(validateManual({ "Galaxy Brain": 3 }), { "Galaxy Brain": 3 });
  assert.throws(() => validateManual({ "Galaxy Brain": -1 }));
  assert.throws(() => validateManual({ "Made Up": 1 }));
  assert.throws(() => validateManual([1, 2]));
});

test("redact removes tokens", () => {
  const token = "ghp_1234567890abcdefghijklmnopqrstuv";
  assert.ok(!redact(`failed with ${token} in it`, token).includes(token));
  assert.ok(!redact("saw github_pat_1234567890abcdefghijklmnopqrstuv somewhere").includes("github_pat_"));
});

test("link header parsing", () => {
  const links = parseLinkHeader('<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=5>; rel="last"');
  assert.strictEqual(links.next, "https://api.github.com/x?page=2");
  assert.strictEqual(links.last, "https://api.github.com/x?page=5");
  assert.deepStrictEqual(parseLinkHeader(null), {});
});

test("client refuses non-GitHub URLs", async () => {
  const client = new GitHubClient({ fetchImpl: async () => fakeRes(200, {}), sleep: noSleep });
  await assert.rejects(() => client.get("https://evil.example.com/steal"), /Refusing non-GitHub/);
});

test("rate limit is retried, then succeeds", async () => {
  let calls = 0;
  const client = new GitHubClient({
    sleep: noSleep,
    fetchImpl: async () => {
      calls++;
      if (calls === 1) return fakeRes(403, { message: "rate limited" }, { "x-ratelimit-remaining": "0", "retry-after": "1" });
      return fakeRes(200, { total_count: 7 }, { "x-ratelimit-remaining": "59", "x-ratelimit-limit": "60" });
    },
  });
  const { body } = await client.get("/search/issues?q=x");
  assert.strictEqual(body.total_count, 7);
  assert.strictEqual(calls, 2);
  assert.strictEqual(client.rateLimit.remaining, 59);
});

test("token is sent as a header and never appears in errors", async () => {
  const token = "ghp_1234567890abcdefghijklmnopqrstuv";
  let seenAuth = null;
  const client = new GitHubClient({
    token,
    sleep: noSleep,
    maxRetries: 0,
    fetchImpl: async (url, opts) => {
      seenAuth = opts.headers.Authorization;
      return fakeRes(401, { message: `bad credentials ${token}` });
    },
  });
  await assert.rejects(
    () => client.get("/user"),
    (err) => !err.message.includes(token) && err.message.includes("[redacted]"),
  );
  assert.strictEqual(seenAuth, `Bearer ${token}`);
});

test("etag cache reuses a 304 response and stores no token", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-test-"));
  const file = path.join(dir, "cache.json");
  const token = "ghp_1234567890abcdefghijklmnopqrstuv";
  let calls = 0;
  const fetchImpl = async (url, opts) => {
    calls++;
    if (opts.headers["If-None-Match"] === '"abc"') return fakeRes(304, null);
    return fakeRes(200, { total_count: 3 }, { etag: '"abc"' });
  };
  const first = new GitHubClient({ token, fetchImpl, cache: new Cache(file), sleep: noSleep });
  await first.get("/search/issues?q=x");
  first.cache.save();
  assert.ok(!fs.readFileSync(file, "utf8").includes(token));

  const second = new GitHubClient({ token, fetchImpl, cache: new Cache(file), sleep: noSleep });
  const { body, fromCache } = await second.get("/search/issues?q=x");
  assert.strictEqual(body.total_count, 3);
  assert.strictEqual(fromCache, true);
  assert.strictEqual(calls, 2);
});

test("report paginates repos, excludes forks, marks unknowns honestly", async () => {
  const fetchImpl = async (url) => {
    if (url.includes("/search/issues")) {
      return fakeRes(200, { total_count: 65, incomplete_results: false }, { "x-ratelimit-remaining": "58", "x-ratelimit-limit": "60" });
    }
    if (url.includes("page=2")) {
      return fakeRes(200, [{ full_name: "u/best", stargazers_count: 20, fork: false }]);
    }
    return fakeRes(200, [
      { full_name: "u/small", stargazers_count: 3, fork: false },
      { full_name: "u/forked", stargazers_count: 999, fork: true },
    ], { link: '<https://api.github.com/users/u/repos?per_page=100&type=owner&page=2>; rel="next"' });
  };
  const r = await report("some-user", { token: null, fetchImpl, sleep: noSleep });
  assert.strictEqual(r.achievements["Pull Shark"].value, 65);
  assert.strictEqual(r.achievements["Pull Shark"].level, "bronze");
  assert.strictEqual(r.achievements["Pull Shark"].remaining, 63);
  assert.strictEqual(r.achievements["Starstruck"].value, 20);
  assert.strictEqual(r.achievements["Starstruck"].repo, "u/best");
  assert.strictEqual(r.achievements["Galaxy Brain"].value, null);
  assert.strictEqual(r.achievements["Galaxy Brain"].source, "unknown");
  assert.strictEqual(r.achievements["Pair Extraordinaire"].source, "unknown");
  assert.strictEqual(r.rate_limit.remaining, 58);
});

test("manual counts are labelled manual, not verified", async () => {
  const fetchImpl = async (url) => url.includes("/search/issues")
    ? fakeRes(200, { total_count: 2 })
    : fakeRes(200, []);
  const r = await report("some-user", {
    token: null, fetchImpl, sleep: noSleep,
    manual: { "Galaxy Brain": 3, "Pair Extraordinaire": 1 },
  });
  assert.strictEqual(r.achievements["Galaxy Brain"].value, 3);
  assert.strictEqual(r.achievements["Galaxy Brain"].source, "manual");
  assert.strictEqual(r.achievements["Pair Extraordinaire"].level, "base");
});

test("incomplete search results produce a warning", async () => {
  const fetchImpl = async (url) => url.includes("/search/issues")
    ? fakeRes(200, { total_count: 10, incomplete_results: true })
    : fakeRes(200, []);
  const r = await report("some-user", { token: null, fetchImpl, sleep: noSleep });
  assert.strictEqual(r.warnings.length, 1);
});

test("markdown report renders unknown as unknown", async () => {
  const fetchImpl = async (url) => url.includes("/search/issues")
    ? fakeRes(200, { total_count: 2 })
    : fakeRes(200, [{ full_name: "u/a", stargazers_count: 16, fork: false }]);
  const r = await report("some-user", { token: null, fetchImpl, sleep: noSleep });
  const md = toMarkdown(r);
  assert.ok(md.includes("| Pull Shark | 2 | base | 16 | 14 | github-api |"));
  assert.ok(md.includes("| Galaxy Brain | unknown | unknown |"));
  assert.ok(md.includes("Most-starred repository: u/a (16 stars)"));
});

test("argument parsing", () => {
  assert.deepStrictEqual(parseArgs(["some-user"]).username, "some-user");
  assert.strictEqual(parseArgs(["some-user", "--format", "md"]).format, "md");
  assert.throws(() => parseArgs(["some-user", "--format", "yaml"]));
  assert.throws(() => parseArgs(["some-user", "--token", "secret"]));
});
