// Live demo logic for gh-achievement-tracker.
// Runs in the browser against the public GitHub API. No token is used
// or asked for, so the usual unauthenticated rate limit applies.
// Counts the public API cannot verify are shown as unknown, not guessed.
"use strict";

var TIERS = {
  "Pull Shark": [2, 16, 128, 1024],
  "Pair Extraordinaire": [1, 10, 24, 48],
  "Galaxy Brain": [2, 8, 16, 32],
  "Starstruck": [16, 128, 512, 4096]
};
var TIER_NAMES = ["base", "bronze", "silver", "gold"];

function validateUsername(username) {
  if (typeof username !== "string" ||
      !/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(username)) {
    throw new Error("Enter a valid GitHub username.");
  }
  return username;
}

function tierFor(name, value) {
  var tiers = TIERS[name];
  if (!tiers) throw new Error("Unknown achievement: " + name);
  if (!Number.isInteger(value) || value < 0) throw new Error("Invalid count for " + name);
  var level = -1;
  tiers.forEach(function (t, i) { if (value >= t) level = i; });
  var next = level + 1 < tiers.length ? tiers[level + 1] : null;
  var floor = level >= 0 ? tiers[level] : 0;
  // Progress inside the current tier, so the bar does not sit near full
  // for the whole bronze-to-silver stretch.
  var percent = next === null ? 100 : Math.min(100, Math.round(((value - floor) / (next - floor)) * 100));
  return {
    value: value,
    level: level >= 0 ? TIER_NAMES[level] : "none yet",
    next: next,
    remaining: next === null ? 0 : next - value,
    percent: percent
  };
}

function bestRepo(repos) {
  var own = (repos || []).filter(function (r) {
    return r && !r.fork && Number.isInteger(r.stargazers_count);
  });
  var best = null;
  own.forEach(function (r) {
    if (!best || r.stargazers_count > best.stargazers_count) best = r;
  });
  return { best: best, checked: own.length };
}

function parseNextLink(header) {
  if (!header) return null;
  var parts = header.split(",");
  for (var i = 0; i < parts.length; i++) {
    var m = parts[i].match(/<([^>]+)>;\s*rel="([^"]+)"/);
    if (m && m[2] === "next") {
      // Only follow pagination back to the GitHub API.
      try {
        var url = new URL(m[1]);
        return url.origin === "https://api.github.com" ? url.toString() : null;
      } catch (e) { return null; }
    }
  }
  return null;
}

async function apiGet(url, fetchImpl) {
  var res = await fetchImpl(url, { headers: { Accept: "application/vnd.github+json" } });
  if (!res.ok) {
    var remaining = res.headers && res.headers.get ? res.headers.get("x-ratelimit-remaining") : null;
    if (res.status === 403 && remaining === "0") {
      throw new Error("GitHub API rate limit reached for this browser. Wait a bit and try again, or use the command line tool with a token.");
    }
    if (res.status === 404) throw new Error("GitHub user not found. Check the username.");
    throw new Error("GitHub API error " + res.status + ". Try again in a moment.");
  }
  return res;
}

async function loadReport(username, fetchImpl) {
  validateUsername(username);
  var doFetch = fetchImpl || fetch;
  var q = encodeURIComponent("author:" + username + " type:pr is:merged");
  var searchRes = await apiGet("https://api.github.com/search/issues?q=" + q + "&per_page=1", doFetch);
  var search = await searchRes.json();
  if (!Number.isInteger(search.total_count)) throw new Error("Unexpected response from GitHub search.");

  var repos = [];
  var url = "https://api.github.com/users/" + encodeURIComponent(username) + "/repos?per_page=100&type=owner";
  for (var page = 0; url && page < 20; page++) {
    var res = await apiGet(url, doFetch);
    var body = await res.json();
    if (!Array.isArray(body)) throw new Error("Unexpected response from GitHub repos.");
    repos = repos.concat(body);
    url = parseNextLink(res.headers && res.headers.get ? res.headers.get("link") : null);
  }
  var star = bestRepo(repos);
  return {
    username: username,
    incomplete: !!search.incomplete_results,
    pullShark: tierFor("Pull Shark", search.total_count),
    starstruck: tierFor("Starstruck", star.best ? star.best.stargazers_count : 0),
    bestRepo: star.best ? star.best.full_name : null,
    reposChecked: star.checked
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { TIERS, TIER_NAMES, validateUsername, tierFor, bestRepo, parseNextLink, loadReport };
}

// Browser wiring. Guarded so the logic above can be tested in Node.
if (typeof document !== "undefined") {
  var form = document.getElementById("lookup");
  var input = document.getElementById("username");
  var statusEl = document.getElementById("status");
  var resultsEl = document.getElementById("results");

  function card(name, detail, tier, extra) {
    var nextText = tier.next === null
      ? "Top tier reached."
      : tier.remaining + " more to reach " + tier.next + ".";
    return "<section class=\"card\"><h2>" + name + "</h2>" +
      "<p class=\"count\">" + tier.value + "</p>" +
      "<p>" + detail + "</p>" +
      "<p>Level: <strong>" + tier.level + "</strong>. " + nextText + "</p>" +
      (extra ? "<p>" + extra + "</p>" : "") +
      "<div class=\"bar\" role=\"progressbar\" aria-label=\"" + name + " progress\" aria-valuemin=\"0\" aria-valuemax=\"100\" aria-valuenow=\"" + tier.percent + "\">" +
      "<span style=\"width:" + tier.percent + "%\"></span></div>" +
      "<p class=\"small\">" + tier.percent + "% of the way through this tier.</p></section>";
  }

  function unknownCard(name, detail) {
    return "<section class=\"card\"><h2>" + name + "</h2>" +
      "<p class=\"count\">unknown</p><p>" + detail + "</p>" +
      "<div class=\"bar unknown\" aria-hidden=\"true\"><span></span></div>" +
      "<p class=\"small\">The public GitHub API does not expose this count, so this page will not guess it. " +
      "Check your profile, then track it with the command line tool and a manual counts file.</p></section>";
  }

  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  async function run(username) {
    statusEl.textContent = "Checking " + username + " on the GitHub API...";
    resultsEl.innerHTML = "";
    try {
      var r = await loadReport(username);
      var repoText = r.bestRepo
        ? "Most-starred repository: " + escapeHtml(r.bestRepo) + " (" + r.reposChecked + " owned repositories checked, forks excluded)."
        : "No owned public repositories found.";
      resultsEl.innerHTML =
        card("Pull Shark", "Merged pull requests authored.", r.pullShark,
          r.incomplete ? "GitHub search said results may be incomplete, so this count may be low." : "") +
        card("Starstruck", "Stars on the most-starred owned repository.", r.starstruck, repoText) +
        unknownCard("Galaxy Brain", "Accepted answers in GitHub Discussions.") +
        unknownCard("Pair Extraordinaire", "Merged pull requests with a co-author.");
      statusEl.textContent = "Results for " + r.username + ". Tier thresholds are community-verified; GitHub does not publish them officially.";
      var next = new URL(window.location.href);
      next.searchParams.set("user", r.username);
      window.history.replaceState(null, "", next.toString());
    } catch (err) {
      statusEl.textContent = err.message;
    }
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    var username = input.value.trim();
    try { validateUsername(username); } catch (err) { statusEl.textContent = err.message; return; }
    run(username);
  });

  var start = new URLSearchParams(window.location.search).get("user");
  if (start) {
    input.value = start;
    try { validateUsername(start); run(start); }
    catch (err) { statusEl.textContent = err.message; }
  }
}
