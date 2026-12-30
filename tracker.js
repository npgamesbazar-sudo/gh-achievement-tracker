#!/usr/bin/env node
// gh-achievement-tracker: progress toward GitHub profile achievements
// (Pull Shark, Galaxy Brain, Pair Extraordinaire, Starstruck) from the
// public GitHub API. Counts the API cannot verify are reported as
// unknown, never guessed. A token is read from the environment only and
// is never printed, cached, or included in a report.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const API_BASE = "https://api.github.com";
const TIERS = {
  "Pull Shark": [2, 16, 128, 1024],
  "Pair Extraordinaire": [1, 10, 24, 48],
  "Galaxy Brain": [2, 8, 16, 32],
  "Starstruck": [16, 128, 512, 4096],
};
const TIER_NAMES = ["base", "bronze", "silver", "gold"];
// Achievements with no reliable public API count. A user may supply a
// count by hand; it is then labelled manual, not verified.
const MANUAL_ONLY = {
  "Galaxy Brain": "Accepted discussion answers are not exposed by the public REST API.",
  "Pair Extraordinaire": "Co-authored merged pull requests are not reliably countable through the public API.",
};

function tierFor(name, value) {
  const tiers = TIERS[name];
  if (!tiers) throw new Error(`Unknown achievement: ${name}`);
  if (!Number.isInteger(value) || value < 0) throw new Error(`Invalid count for ${name}: ${value}`);
  let level = -1;
  tiers.forEach((t, i) => { if (value >= t) level = i; });
  const next = level + 1 < tiers.length ? tiers[level + 1] : null;
  return {
    value,
    reached: level >= 0 ? tiers[level] : 0,
    level: level >= 0 ? TIER_NAMES[level] : "none",
    next,
    remaining: next === null ? 0 : next - value,
  };
}

function validateUsername(username) {
  // GitHub logins: 1-39 chars, alphanumeric or single hyphens,
  // not starting or ending with a hyphen.
  if (typeof username !== "string" ||
      !/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(username)) {
    throw new Error(`Invalid GitHub username: ${JSON.stringify(String(username))}`);
  }
  return username;
}

function redact(text, token) {
  let out = String(text);
  if (token) out = out.split(token).join("[redacted]");
  // Belt and braces: strip anything that looks like a GitHub token.
  return out.replace(/\b(gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[redacted]");
}

function parseLinkHeader(header) {
  const links = {};
  if (!header) return links;
  for (const part of header.split(",")) {
    const m = part.match(/<([^>]+)>;\s*rel="([^"]+)"/);
    if (m) links[m[2]] = m[1];
  }
  return links;
}

// Small on-disk ETag cache. Stores response bodies and ETags only,
// never the token. Written atomically with owner-only permissions.
class Cache {
  constructor(file) {
    this.file = file || null;
    this.data = {};
    if (this.file) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) this.data = parsed;
      } catch { this.data = {}; } // missing or corrupt cache: start fresh
    }
  }
  get(url) {
    const entry = this.data[url];
    return entry && typeof entry.etag === "string" && "body" in entry ? entry : null;
  }
  set(url, etag, body) {
    if (!this.file || !etag) return;
    this.data[url] = { etag, body, stored_at: new Date().toISOString() };
  }
  save() {
    if (!this.file) return;
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

class GitHubClient {
  constructor({ token, fetchImpl, cache, maxRetries = 3, timeoutMs = 15000, sleep } = {}) {
    this.token = token || null;
    this.fetch = fetchImpl || globalThis.fetch;
    if (typeof this.fetch !== "function") throw new Error("No fetch implementation available (Node 18+ required)");
    this.cache = cache || new Cache(null);
    this.maxRetries = maxRetries;
    this.timeoutMs = timeoutMs;
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.rateLimit = null;
  }

  retryDelayMs(res, attempt) {
    const retryAfter = Number(res.headers.get("retry-after"));
    if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, 60000);
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    if (Number.isFinite(reset) && reset > 0) {
      const wait = reset * 1000 - Date.now();
      if (wait > 0) return Math.min(wait, 60000);
    }
    return Math.min(1000 * 2 ** attempt, 15000);
  }

  async get(url) {
    // Only ever talk to the real GitHub API, even if a Link header or a
    // cache entry points elsewhere.
    const parsed = new URL(url, API_BASE);
    if (parsed.origin !== API_BASE) throw new Error(`Refusing non-GitHub API URL: ${parsed.origin}`);
    const full = parsed.toString();
    const cached = this.cache.get(full);

    for (let attempt = 0; ; attempt++) {
      const headers = {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "gh-achievement-tracker",
      };
      if (this.token) headers.Authorization = `Bearer ${this.token}`;
      if (cached) headers["If-None-Match"] = cached.etag;

      let res;
      try {
        res = await this.fetch(full, { headers, signal: AbortSignal.timeout(this.timeoutMs) });
      } catch (err) {
        if (attempt < this.maxRetries) { await this.sleep(this.retryDelayMs({ headers: new Map() }, attempt)); continue; }
        throw new Error(redact(`Network error calling GitHub API: ${err.message}`, this.token));
      }

      const remaining = res.headers.get("x-ratelimit-remaining");
      if (remaining !== null) {
        this.rateLimit = {
          remaining: Number(remaining),
          limit: Number(res.headers.get("x-ratelimit-limit")),
          reset: Number(res.headers.get("x-ratelimit-reset")) || null,
        };
      }

      if (res.status === 304 && cached) {
        return { body: cached.body, links: {}, fromCache: true };
      }

      const rateLimited = res.status === 429 ||
        (res.status === 403 && (remaining === "0" || res.headers.get("retry-after")));
      if ((rateLimited || res.status >= 500) && attempt < this.maxRetries) {
        await this.sleep(this.retryDelayMs(res, attempt));
        continue;
      }
      if (!res.ok) {
        let detail = "";
        try { detail = (await res.json()).message || ""; } catch { /* body may not be JSON */ }
        const hint = rateLimited
          ? " Rate limit reached; set GITHUB_TOKEN to raise it."
          : res.status === 404 ? " Check the username." : "";
        throw new Error(redact(`GitHub API ${res.status} for ${parsed.pathname}${detail ? `: ${detail}` : ""}.${hint}`, this.token));
      }

      const body = await res.json();
      this.cache.set(full, res.headers.get("etag"), body);
      return { body, links: parseLinkHeader(res.headers.get("link")), fromCache: false };
    }
  }

  async getAllPages(firstUrl, maxPages = 20) {
    const items = [];
    let url = firstUrl;
    for (let page = 0; url && page < maxPages; page++) {
      const { body, links } = await this.get(url);
      if (!Array.isArray(body)) throw new Error(`Expected a list from ${new URL(url, API_BASE).pathname}`);
      items.push(...body);
      url = links.next || null;
    }
    return items;
  }
}

function validateManual(manual) {
  const out = {};
  if (!manual) return out;
  if (typeof manual !== "object" || Array.isArray(manual)) throw new Error("Manual counts must be a JSON object");
  for (const [name, value] of Object.entries(manual)) {
    if (!TIERS[name]) throw new Error(`Unknown achievement in manual counts: ${name}`);
    if (!Number.isInteger(value) || value < 0 || value > 1e9) {
      throw new Error(`Manual count for ${name} must be a non-negative integer`);
    }
    out[name] = value;
  }
  return out;
}

async function report(username, options = {}) {
  validateUsername(username);
  const manual = validateManual(options.manual);
  const client = options.client || new GitHubClient({
    token: options.token !== undefined ? options.token : process.env.GITHUB_TOKEN,
    fetchImpl: options.fetchImpl,
    cache: options.cache,
    sleep: options.sleep,
  });
  const warnings = [];
  const achievements = {};

  // Pull Shark: merged pull requests authored by the user.
  const q = encodeURIComponent(`author:${username} type:pr is:merged`);
  const merged = await client.get(`/search/issues?q=${q}&per_page=1`);
  if (!Number.isInteger(merged.body.total_count)) throw new Error("Unexpected search response from GitHub API");
  if (merged.body.incomplete_results) warnings.push("GitHub search returned incomplete results; the merged PR count may be low.");
  achievements["Pull Shark"] = {
    ...tierFor("Pull Shark", merged.body.total_count),
    source: "github-api",
    detail: "merged pull requests authored",
  };

  // Starstruck: most stars on one owned, non-fork repository.
  const repos = await client.getAllPages(`/users/${encodeURIComponent(username)}/repos?per_page=100&type=owner`);
  const own = repos.filter((r) => r && !r.fork && Number.isInteger(r.stargazers_count));
  const best = own.reduce((a, r) => (r.stargazers_count > (a?.stargazers_count ?? -1) ? r : a), null);
  achievements["Starstruck"] = {
    ...tierFor("Starstruck", best ? best.stargazers_count : 0),
    source: "github-api",
    detail: "stars on the most-starred owned repository",
    repo: best ? best.full_name : null,
    repositories_checked: own.length,
  };

  // Galaxy Brain and Pair Extraordinaire: honest unknown unless the
  // user supplies a count, which stays labelled manual.
  for (const [name, reason] of Object.entries(MANUAL_ONLY)) {
    if (name in manual) {
      achievements[name] = { ...tierFor(name, manual[name]), source: "manual", detail: reason };
    } else {
      achievements[name] = {
        value: null, reached: null, level: "unknown", next: null, remaining: null,
        source: "unknown", detail: `${reason} Supply a count with --manual to track it.`,
      };
    }
  }

  if (client.cache) client.cache.save();
  return {
    username,
    generated_at: new Date().toISOString(),
    achievements,
    rate_limit: client.rateLimit,
    warnings,
    notes: [
      "Tier thresholds are community-verified; GitHub does not publish them officially.",
      "Counts labelled manual or unknown are not verified by the GitHub API.",
    ],
  };
}

function toMarkdown(r) {
  const lines = [
    `# GitHub achievements for ${r.username}`,
    "",
    `Generated ${r.generated_at}. Tier thresholds are community-verified; GitHub does not publish them officially.`,
    "",
    "| Achievement | Count | Level | Next tier | Remaining | Source |",
    "| --- | ---: | --- | ---: | ---: | --- |",
  ];
  for (const [name, a] of Object.entries(r.achievements)) {
    const cell = (v) => (v === null || v === undefined ? "unknown" : String(v));
    lines.push(`| ${name} | ${cell(a.value)} | ${a.level} | ${cell(a.next)} | ${cell(a.remaining)} | ${a.source} |`);
  }
  const star = r.achievements["Starstruck"];
  if (star && star.repo) lines.push("", `Most-starred repository: ${star.repo} (${star.value} stars).`);
  for (const [name, a] of Object.entries(r.achievements)) {
    if (a.source !== "github-api") lines.push(`- ${name}: ${a.detail}`);
  }
  for (const w of r.warnings || []) lines.push(`- Warning: ${w}`);
  if (r.rate_limit) lines.push("", `GitHub API rate limit remaining: ${r.rate_limit.remaining} of ${r.rate_limit.limit}.`);
  return lines.join("\n") + "\n";
}

function parseArgs(argv) {
  const opts = { format: "json", cacheFile: null, manualFile: null };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--format") opts.format = argv[++i];
    else if (arg === "--cache") opts.cacheFile = argv[++i];
    else if (arg === "--manual") opts.manualFile = argv[++i];
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
    else positional.push(arg);
  }
  if (!["json", "md", "markdown"].includes(opts.format)) throw new Error("--format must be json or md");
  if (positional.length > 1) throw new Error("Expected one username");
  opts.username = positional[0];
  return opts;
}

const USAGE = `Usage: gh-achievement-tracker <username> [--format json|md] [--cache <file>] [--manual <file>]

Tracks Pull Shark and Starstruck from the GitHub API. Galaxy Brain and
Pair Extraordinaire cannot be verified through the public API, so they
are reported as unknown unless you supply counts in a manual JSON file,
for example: {"Galaxy Brain": 3, "Pair Extraordinaire": 1}

Set GITHUB_TOKEN in the environment to raise the API rate limit.
The token is never printed or cached.`;

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help || !opts.username) {
    console.log(USAGE);
    return opts.help ? 0 : 2;
  }
  let manual = null;
  if (opts.manualFile) {
    manual = JSON.parse(fs.readFileSync(opts.manualFile, "utf8"));
  }
  const r = await report(opts.username, {
    manual,
    cache: opts.cacheFile ? new Cache(opts.cacheFile) : null,
  });
  console.log(opts.format === "json" ? JSON.stringify(r, null, 2) : toMarkdown(r).trimEnd());
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((err) => {
      console.error(redact(err.message, process.env.GITHUB_TOKEN));
      process.exitCode = 1;
    });
}

module.exports = { TIERS, tierFor, validateUsername, validateManual, redact, parseLinkHeader, Cache, GitHubClient, report, toMarkdown, parseArgs };
