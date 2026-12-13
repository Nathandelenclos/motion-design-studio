# ADR-0017: Vendor Geist and Geist Mono for the Studio UI

Date: 2026-12-13

## Status

Accepted (Nathan Delenclos, maintainer decision on MDS-62, 2026-12-13)

## Context and problem

Studio uses the operating system's UI font. The same heading can change width and weight across machines. MDS-62 calls for Geist for interface text and Geist Mono for numeric readouts. Studio runs on loopback and must load both families offline. The project Theme still controls typography in the scene preview and rendered video.

## Decision criteria

1. Load both faces from the Studio origin under `font-src 'self'`.
2. Preserve upstream upright glyph coverage and variable weights from 100 to 900.
3. Ship the copyright and full licence with the fonts.
4. Limit the published package size and make updates reproducible.

## Considered options

| Criterion | Vendor Vercel's WOFF2 files | Install both Fontsource variable packages at 5.3.1 |
| --- | --- | --- |
| Delivery | Vite emits two local assets. | Vite emits the imported subsets locally. |
| Coverage | One upright file per family, weights 100 to 900. | Same weight range. Latin alone omits separate subsets such as Cyrillic and Vietnamese. |
| Licence | Include the upstream SIL OFL 1.1 notice. | Include both packages' OFL 1.1 notices. |
| Font bytes before packing | 140,960 | 52,528 for Latin alone. The equivalent full coverage size is unknown. |
| Updates | Verify and replace two files and a notice manually. | Update two locked dependencies and check the emitted subsets and notices. |

## Decision

Vendor the two unmodified upright faces from Vercel's `geist@1.10.0` npm archive. This keeps the upstream glyph set in one request per family without adding an npm dependency. Copy the complete `LICENSE.txt`, including the copyright, into `THIRD_PARTY_NOTICES.md`.

| Path in the npm archive under `package/` | Bytes | SHA-256 |
| --- | ---: | --- |
| `dist/fonts/geist-sans/Geist-Variable.woff2` | 69,764 | `67bf41ef6cef0fc7d3e1e5abe1e04e1e1d4ba0792ae2da13658b72c1b6b7c2ef` |
| `dist/fonts/geist-mono/GeistMono-Variable.woff2` | 71,196 | `a3046bc79f8898944237f1a313717eb814d269de934e00f8ab9501d473f84c6e` |
| `LICENSE.txt` | 4,368 | `930853ee1daa68554d9e35c8a9175affb74f699fad9a5da6ee5ebe76379d9137` |

The GitHub v1.10.0 archive calls the same binaries `Geist[wght].woff2` and `GeistMono[wght].woff2`. Their hashes match. Its `OFL.txt` carries a different copyright line, so use the notice from the pinned npm archive.

Serve both faces through Studio's existing `/assets/` route. Set the Studio document's CSP to allow fonts only from `'self'`. Use no Google Fonts or CDN requests. Lead `--font-ui` with Geist and `--font-time` with Geist Mono. Keep system fallbacks and use `font-display: swap`, weight 400 for regular text and 600 for emphasis.

## Consequences

### Positive

Studio can display both families offline. The existing package allowlist covers the built assets and third-party notices.

### Negative

The inputs add 145,328 bytes unpacked. A gzip tar archive of just those three files measured 144,418 bytes, so budget about 141 KiB of extra download. The actual npm tarball delta is unknown until implementation. Text can shift when a fallback gives way to Geist.

### Follow-up

For each update, pin a Vercel release and verify the npm archive against the registry's integrity value. Extract the three files outside the repository. Run `shasum -a 256` on each, compare both fonts with the GitHub release, and review changes to weights, coverage, size and copyright. Record the new version, sizes and hashes alongside the updated assets and notice.

Compare packed npm archives before and after the change. Verify the CSS references both packaged fonts and the package includes the full notice. Check in a browser that both faces load from Studio without CSP violations or third-party requests.

## Links

- [MDS-62 and approved plan](https://kaneo.delenclosnathan.fr/dashboard/workspace/hwfxg1IlIOHQipYMDYIxd4pkk31S5T5m/project/f30qtd5fos7n267fz2fbtfzl/task/a51g6znn6rc6rn21zwo00s3l)
- [Studio loopback API and CSP](0007-expose-commands-to-the-studio-through-a-loopback-api-with-a-launch-token.md)
- [Vercel v1.10.0](https://github.com/vercel/geist-font/releases/tag/v1.10.0) and [geist 1.10.0 archive](https://registry.npmjs.org/geist/-/geist-1.10.0.tgz)
- Fontsource 5.3.1 archives for [Geist](https://registry.npmjs.org/@fontsource-variable/geist/-/geist-5.3.1.tgz) and [Geist Mono](https://registry.npmjs.org/@fontsource-variable/geist-mono/-/geist-mono-5.3.1.tgz)
