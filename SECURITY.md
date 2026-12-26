# Security policy

## Reporting a vulnerability

Please report it privately, not in a public issue or pull request:
[report a vulnerability](https://github.com/Ink01101011/ex-workflow/security/advisories/new)
(the repository's **Security** tab, **Report a vulnerability**).

Useful in a report: the version, the operating system and the Node version, what an attacker controls, the
smallest steps or files that show it, and what happens. Leave out real keys, tokens and private data.

The report stays private between you and the maintainers until a fix is released. Fixes are described in the
release notes and, where it matters to users, in a GitHub security advisory that credits you unless you ask otherwise.

## Supported versions

Fixes go into a new release of the `ex-workflow` npm package.
Only the latest release is supported, so please check that it still shows the problem.

## What counts

- State under `.workflow/` is read from or written to a place outside the project.
- A state file or a config made by someone else runs code, or makes a command hang or use all memory.
- An action is accepted that the rules of the workflow refuse, such as a role doing what only another role may.

ex-workflow records what the host did; it does not run the work itself, so what an agent does with its answer is up to
the host.
