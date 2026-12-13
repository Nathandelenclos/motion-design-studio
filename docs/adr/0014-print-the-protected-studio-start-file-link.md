# ADR-0014: Print the protected Studio start-file link

Date: 2026-12-13

## Status

Accepted (Nathan Delenclos, maintainer decision on MDS-15, 2026-12-13)

Amends [ADR-0007](0007-expose-commands-to-the-studio-through-a-loopback-api-with-a-launch-token.md) for terminal output.

## Context and problem

ADR-0007 lets a person open Studio from an interactive terminal using the URL with the launch token in its fragment. Terminal scrollback and recordings can retain that token while the Studio process is still running.

## Decision criteria

1. Keep the token out of terminal output and browser process arguments.
2. Keep a link a person can open from an interactive terminal.

## Considered options

| Option | Token exposure | Terminal fallback |
| --- | --- | --- |
| Print the Studio URL with its token fragment | Anyone who can read the captured output can use the token while the process runs. | The link works for the life of the process. |
| Print the URL of the owner-only start file | Reading the token requires the operating system user's file access until the file is removed. | The link works until the first authenticated API request or shutdown. |

## Decision

When stdout is a terminal, print the `file:` URL of the existing start file. Open the browser with the same URL. Keep the file mode at 0600 and delete it after the first authenticated API request or on shutdown.

## Consequences

The token stays out of normal terminal output and process arguments. Once Studio authenticates, the printed link expires. Opening it again from the terminal requires a new launch. Browser sandboxes that restrict access to the temporary directory can prevent this fallback from opening. The initial redirect can leave a token fragment in browser history. The token expires with the Studio process.

## Links

- [MDS-15 maintainer decision](https://kaneo.delenclosnathan.fr/dashboard/workspace/hwfxg1IlIOHQipYMDYIxd4pkk31S5T5m/project/f30qtd5fos7n267fz2fbtfzl/task/peoxq394fxdfhhx2fs425tbc)
