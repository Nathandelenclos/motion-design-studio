# ADR-0015: Restrict browser network access during renders

Date: 2026-12-13

## Status

Accepted (Nathan Delenclos, autonomous session, 2026-12-13)

## Context and problem

[ADR-0007](0007-expose-commands-to-the-studio-through-a-loopback-api-with-a-launch-token.md) keeps `render` off the studio and agent allowlists until the render's network restriction is verified. Chrome Headless Shell evaluates scene code during composition selection and frame rendering. Remotion can also download media in Node on the scene's behalf. Both paths can reach services outside the project unless the renderer constrains their destinations.

## Decision criteria

1. Both browser phases can read the generated bundle and staged project files. Block requests to other origins before they reach the destination.
2. A denied request fails the render. Report the destination without paths, parameters or credentials.
3. Keep the existing renderer and its Remotion version. Keep studio and agent exposure gated on verified coverage.

## Considered options

### Intercept requests on individual pages

Page interception is close to the scene and can identify the full origin. Remotion owns page creation and replacement, and its public render API has no pre-navigation interception hook for every page and worker. Interception also leaves DNS, WebRTC and Node media fetches outside its scope.

### Configure a loopback proxy at browser launch

Chromium uses the same proxy policy for composition selection, render tabs and their workers. A loopback proxy can deny CONNECT tunnels and forward reads to a single bundle endpoint. Remotion's frame proxy and Node media downloader also need source validation. Some browser mechanisms can be switched off without exposing a destination to the proxy.

## Decision

Launch Chrome Headless Shell through a loopback proxy for each render. Remotion's public `chromiumOptions.flags` removes the direct-proxy defaults and overrides the implicit loopback bypass. The proxy forwards GET and HEAD only to the selected bundle origin. Remotion must acquire the selected port before navigating. For off-thread video and Node media downloads, accept staged `/public/` URLs on that origin and inline `data:` assets. The proxy refuses CONNECT and WebSocket upgrades. The first refusal cancels the render, and a refused render never publishes output. A CONNECT request provides a host and port, so its error reports that authority.

Suppress Remotion's raw error logs within each render because Chrome can include a full URL in a diagnostic. Report the first refusal through the render error, before publishing output. `check` uses the same policy for composition selection, stills and the audio mix.

Configure Chrome to suppress DNS prefetch, reject hostname lookups outside the numeric loopback proxy, disable QUIC and disallow non-proxied WebRTC UDP. A local macOS Headless Shell probe confirmed zero packets at a fake STUN server with these restrictions. DNS speculation and WebRTC attempts suppressed inside Chromium do not currently produce an origin error. Coverage across WebRTC transports and platforms remains unverified. WebTransport is also a known gap. A local WebTransport probe sent no datagrams, but its failed connection lets the render succeed if the scene handles the failure. Keep `render` and `check` off the studio and agent allowlists.

## Consequences

Local assets, fonts, and library files still load. Short render tests use a second loopback endpoint and check that HTTP, HTTPS, WS and WSS attempts fail with no connection to that endpoint. Remote media and fonts must be copied into the project before rendering.

The Node process keeps its normal network permissions. Rspack compiles ordinary scene modules for browser evaluation. Any build-time plugin, loader or dependency code that executes in Node, tool provisioning such as Chrome download, and the encoding process have their existing permissions. This decision covers the browser request path and Remotion's guarded media sources. OS-level process isolation and complete reporting for DNS, WebRTC and WebTransport remain open.

## Links

- [MDS-53](https://kaneo.delenclosnathan.fr/dashboard/workspace/hwfxg1IlIOHQipYMDIxd4pkk31S5T5m/project/f30qtd5fos7n267fz2fbtfzl/task/nfr29isr0w3pfvyl0joalt3v)
- [Remotion 4.0.549 Chromium flags](https://github.com/remotion-dev/remotion/blob/v4.0.549/packages/docs/docs/chromium-flags.mdx)
