#!/usr/bin/env node
// Reports progress toward GitHub profile achievements using the public GitHub API.
const TIERS = {
  "Pull Shark": [2, 16, 128, 1024],
  "Pair Extraordinaire": [1, 10, 24, 48],
  "Galaxy Brain": [2, 8, 16, 32],
  "Starstruck": [16, 128, 512, 4096],
};
function tierFor(name, value) {
  const tiers = TIERS[name];
  let reached = 0;
  for (const t of tiers) if (value >= t) reached = t;
  const next = tiers.find((t) => value < t) || null;
  return { value, reached, next, remaining: next ? next - value : 0 };
}
async function api(path, token) {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "gh-achievement-tracker" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`https://api.github.com${path}`, { headers });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${path}`);
  return res.json();
}
async function report(username, token) {
  const q = encodeURIComponent(`author:${username} type:pr is:merged`);
  const merged = await api(`/search/issues?q=${q}&per_page=1`, token);
  const repos = await api(`/users/${username}/repos?per_page=100&type=owner`, token);
  const best = repos.reduce((a, r) => (r.stargazers_count > (a?.stargazers_count ?? -1) ? r : a), null);
  return {
    username,
    "Pull Shark": tierFor("Pull Shark", merged.total_count),
    "Starstruck": { ...tierFor("Starstruck", best ? best.stargazers_count : 0), repo: best ? best.full_name : null },
  };
}
if (require.main === module) {
  const username = process.argv[2];
  if (!username) { console.error("Usage: gh-achievement-tracker <username>"); process.exit(2); }
  report(username, process.env.GITHUB_TOKEN)
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = { tierFor, report };
