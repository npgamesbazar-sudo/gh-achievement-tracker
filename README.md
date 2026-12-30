# gh-achievement-tracker

Track your GitHub profile achievements from the command line: Pull Shark,
Galaxy Brain, Pair Extraordinaire, and Starstruck progress, with the
current count, tier reached, next tier, and how many you still need.

It uses the public GitHub API. Counts the API cannot verify are shown as
unknown, not guessed, and counts you supply yourself are labelled manual.

Live demo, no install and no token:
https://npgamesbazar-sudo.github.io/gh-achievement-tracker/

## What it tracks

| Achievement | What counts | Tiers |
| --- | --- | --- |
| Pull Shark | Merged pull requests you authored | 2, 16, 128, 1024 |
| Starstruck | Stars on your most-starred repository | 16, 128, 512, 4096 |
| Galaxy Brain | Accepted answers in GitHub Discussions | 2, 8, 16, 32 |
| Pair Extraordinaire | Merged pull requests with a co-author | 1, 10, 24, 48 |

Pull Shark and Starstruck come straight from the GitHub API. Galaxy Brain
and Pair Extraordinaire are not exposed by the public API in a reliable
way, so the tool reports them as unknown unless you pass your own counts
with `--manual`. Tier thresholds are community-verified; GitHub does not
publish them officially.

## Install

Requires Node.js 18 or newer. There are no dependencies.

```
git clone https://github.com/npgamesbazar-sudo/gh-achievement-tracker.git
cd gh-achievement-tracker
node tracker.js <username>
```

## Usage

JSON report (default):

```
node tracker.js octocat
```

Markdown report, handy for pasting into a profile README or an issue:

```
node tracker.js octocat --format md
```

Example Markdown output:

```
# GitHub achievements for octocat

| Achievement | Count | Level | Next tier | Remaining | Source |
| --- | ---: | --- | ---: | ---: | --- |
| Pull Shark | 65 | bronze | 128 | 63 | github-api |
| Starstruck | 20 | base | 128 | 108 | github-api |
| Galaxy Brain | unknown | unknown | unknown | unknown | unknown |
| Pair Extraordinaire | unknown | unknown | unknown | unknown | unknown |
```

Track Galaxy Brain and Pair Extraordinaire with a manual counts file:

```
echo '{"Galaxy Brain": 3, "Pair Extraordinaire": 1}' > manual.json
node tracker.js octocat --manual manual.json
```

Cache API responses with ETags so repeat runs are fast and gentle on the
rate limit:

```
node tracker.js octocat --cache ~/.cache/gh-achievement-tracker.json
```

## GitHub token and rate limits

Without a token, GitHub allows 60 API requests per hour. To raise that,
set a token in the environment:

```
GITHUB_TOKEN=<your token> node tracker.js octocat
```

A fine-grained token with no repository permissions is enough for public
data. The token is read from the environment only. It is never printed,
never written to the cache, and is stripped from error messages. There is
deliberately no `--token` flag, because command-line arguments leak into
shell history and process listings.

The tool follows API pagination, retries rate-limit and server errors
with backoff, refuses to talk to any host other than `api.github.com`,
and warns when GitHub search returns incomplete results.

## FAQ

**Why is Galaxy Brain unknown?**
Accepted discussion answers are not available through the public REST
API, and scraping profile pages would be brittle and against the spirit
of the tool. Check your profile, then pass the count with `--manual`.

**Why does my Pull Shark count differ from my profile?**
The count comes from GitHub search for merged pull requests you authored.
Search can lag behind a fresh merge, and the tool warns when GitHub
reports incomplete search results. Private-repository pull requests only
count if your token can see them.

**Does Starstruck count stars on forks?**
No. Forks are excluded, because the achievement is about a repository you
created. The report names the repository it used.

**Is my token safe?**
It stays in the environment, is sent only to `api.github.com` as an
Authorization header, and is redacted from any error output. The cache
file holds response bodies and ETags only, with owner-only permissions.

**Can I use this in CI?**
Yes. Output is JSON by default, the exit code is non-zero on failure, and
`--cache` keeps repeat runs cheap.

## Tests

```
node --test
```

Tests use mocked API responses, so they run offline and never touch your
rate limit.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Bug reports and small, tested
fixes are welcome.

MIT licensed.
