# Contributing

Thanks for looking. This is a small, dependency-free Node.js tool, and it
should stay that way.

## Ground rules

- Real data only. If the GitHub API cannot verify a count, report it as
  unknown or label it manual. Never guess, scrape profile pages, or
  fabricate numbers.
- Tokens come from the `GITHUB_TOKEN` environment variable only. Never
  add a token flag, log a token, or write one to the cache or a report.
- No new runtime dependencies without a good reason. Node 18 built-ins
  cover what this tool needs.
- Keep writing plain. No emoji in code, commits, or docs.

## Making a change

1. Fork the repository and create a branch.
2. Make the change, with a test in `test/tracker.test.js`. Mock the API;
   tests must run offline.
3. Run the tests:

   ```
   node --test
   ```

4. Open a pull request explaining what changed and how you tested it.

## Reporting a bug

Include the command you ran (without any token), the output you got, and
what you expected. If a count looks wrong, say what your profile shows
and when the merge or star happened, since GitHub search can lag.
