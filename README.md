# gh-achievement-tracker

Reports progress toward GitHub profile achievements using the public GitHub API.

## Usage

```sh
node tracker.js <username>
```

The tracker reads public data from the GitHub API and reports how close a user is to the next tier of the achievements it can measure.

Set a `GITHUB_TOKEN` environment variable to raise the API rate limit:

```sh
GITHUB_TOKEN=<token> node tracker.js <username>
```

## Tiers

- Pull Shark (merged pull requests): 2, 16, 128, 1024
- Starstruck (stars on a single repository): 16, 128, 512, 4096

GitHub does not publish these thresholds; the numbers above are community-verified and may change.

## Tests

```sh
node --test
```

## License

MIT
