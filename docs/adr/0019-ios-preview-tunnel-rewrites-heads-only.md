# 0019. The iOS preview tunnel rewrites heads only and keeps a secure stand-in

Status: Accepted
Date: 2026-11-20

The iOS device preview loads an environment's loopback pages in the phone's own webview. A real iPhone sends loopback hosts straight to the phone and never to the webview's proxy. So the page loads under a stand-in host that the proxy carries over the environment's preview tunnel.

Issue #91 found three defects. The proxy swapped `localhost` and the stand-in in every byte, so it changed gzip bodies and WebSocket frames. Literal `127.0.0.1` and `[::1]` requests from the page went to the phone. The stand-in `t3lo.test` was not a secure origin.

### D1. The preview proxy rewrites host names only in HTTP/1.x heads

`CoCodeHttpHostRewriter` replaces the equal-length byte swap. Each SOCKS connection has one rewriter with two directions that share a queue of request methods. Each direction moves through the stages head, body and raw. A head ends at its blank line and has a cap of 64 KiB.

Content-Length and chunked framing set the body, and the rewriter copies body bytes without a change. HEAD, 1xx, 204 and 304 responses have no body. A 101 response, an Upgrade request and a TLS hello send the stream to raw. A head over the cap and a head that the rewriter cannot frame do the same. Raw bytes pass through unchanged until the connection closes. [Rewriter](../../apps/mobile/modules/cocode-preview-tunnel/ios/CoCodeHttpHostRewriter.swift) · [Listener](../../apps/mobile/modules/cocode-preview-tunnel/ios/CoCodeSocksListener.swift)

[criterion:TUNNEL-BODY-UNTOUCHED] Body bytes and upgraded stream bytes leave the rewriter unchanged, for any split of the input into chunks.

[criterion:TUNNEL-HEADER-REWRITE] Requests name `localhost` in the target, Host, Origin and Referer. Responses name the stand-in in Location, Content-Location and Access-Control-Allow-Origin, and they lose a Set-Cookie Domain that names loopback.

#### Formal claim

`TunnelTake` reads one token at a time in the stages head, length and raw. A token in the head stage that does not look like a head sends the stream to raw. `TunnelBodyUntouched` holds: no body token leaves the rewriter rewritten. `TunnelNothingLost` holds: the output and the wire keep the sent order. The mutation that frames a HEAD response by its declared length breaks `TunnelBodyUntouched`. [TunnelHostRewriter.tla](../../.astack/models/TunnelHostRewriter.tla) · [TunnelHostRewriter.cfg](../../.astack/models/TunnelHostRewriter.cfg)

#### Category composition

The `toServer` arrow maps page bytes to server bytes. The `toPage` arrow maps server bytes to page bytes. Each arrow is the identity on body and raw bytes, and it changes only the named head fields. The two arrows share the method queue, so `toPage` frames each response with the method that `toServer` saw. Feeding the input in two chunks gives the same output as one feed, so each arrow distributes over concatenation.

The follow-up change proof links eight code arrows. ADR 0017 gives `tightestPruneLimit`, and ADR 0018 gives `findUnpinnedUses`. ADR 0004 D35 gives `projectScope`, and ADR 0019 gives `toServer`. ADR 0020 gives `approveConnectDevice` for `approve` and `exchangeBootstrap` for `check`. ADR 0021 gives `fromDocument` for `decide` and `managedCapabilityDenial` for `offer`. Each arrow belongs to one record, and no arrow composes with an arrow of another record.

#### Implementation correspondence

`TunnelTake` maps to `Direction.passUntilHead` and the `afterRequest` and `afterResponse` methods. The model stage `length` stands for the Content-Length stage and the chunk stages, which copy bytes the same way. The model framing `none` stands for HEAD, 1xx, 204 and 304. `looksLikeHead` stands for `startIsPlausible`, which needs `HTTP/1.` at the start of a response and a method token at the start of a request.

#### Verification

`tests/run.sh` compiles the rewriter on macOS and runs each case fed whole and byte by byte. The cases cover a gzip body, a split chunked body, HEAD, 204 and an interim 103. They also cover WebSocket frames after a 101, TLS, the head cap and the rewritten fields. On main the run failed 12 of 18 cases against `CoCodeHostSwap`. TLC explores the model with 2 messages, declared lengths up to 2 and 2 raw tokens. [Test runner](../../apps/mobile/modules/cocode-preview-tunnel/tests/main.swift)

The combined follow-up model `.astack/models/FollowupsR7.tla`, with `.astack/models/FollowupsR7.cfg`, holds this record's model as one branch. Its controls link through `.astack/integration-controls.json`.

### D2. Device previews load under the `cocode.localhost` stand-in

WebKit treats `localhost` and any `*.localhost` host as potentially trustworthy (webkit.org/b/219020, in iOS 18). The stand-in is `cocode.localhost`, so a tunnelled page keeps `crypto.subtle`, `crypto.randomUUID`, the clipboard and service workers. The header rewriter removed the equal-length limit that kept `t3lo.test`. `CoCodeLoopback` holds the stand-in, the loopback test and the URL mapping in one Foundation-only file. The listener, the webview and the rewriter use it. [CoCodeLoopback](../../apps/mobile/modules/cocode-preview-tunnel/ios/CoCodeLoopback.swift)

If a real iPhone also sends `*.localhost` names straight to the phone, the stand-in changes to a name outside `.localhost`. That page is not a secure context, so D4 reports secure-context use and offers the streamed browser. The v0.1.19 TestFlight build settles this.

[criterion:TUNNEL-SECURE-STAND-IN] A page at the stand-in host is a secure context with `crypto.randomUUID`. Each loopback page maps to the stand-in once and shows as `localhost`.

#### Formal claim

`standIn` is idempotent: a URL at the stand-in maps to itself, so `decidePolicyFor` never moves a navigation twice. `shown` after `standIn` gives the `localhost` form of each loopback URL. The model treats the stand-in as the one host whose loads reach the environment.

#### Category composition

The `standIn` arrow maps loopback URLs to stand-in URLs and fixes every other URL. The `shown` arrow maps stand-in URLs back to `localhost` URLs. `shown` after `standIn` is the identity on `localhost` URLs and collapses `127.0.0.1`, `[::1]` and `*.localhost` to `localhost`.

#### Implementation correspondence

`CoCodeLoopback.standIn` and `CoCodeLoopback.shown` implement the two arrows. The proxy's `matchDomains` names only the stand-in. The listener accepts the stand-in through `CoCodeLoopback.isLoopbackHost`, and the rewriter maps it to `localhost` for the server.

#### Verification

The runner loads a page at the stand-in in a macOS WKWebView. It reads `isSecureContext` and `typeof crypto.randomUUID`. With `t3lo.test` the page gave `[false,"undefined"]`, and with `cocode.localhost` it gives `[true,"function"]`. The same runner tests the mapping for `localhost`, `127.0.0.1`, `[::1]` and `app.localhost`.

### D3. A page script routes literal loopback URLs, and content rules block the rest

A document-start script runs in every frame of the page world. It maps loopback URLs to the stand-in in fetch, XMLHttpRequest, WebSocket, EventSource, the element `src` and `href` setters and `setAttribute`. `decidePolicyFor` cancels a subframe navigation to loopback, and the frame moves itself with `location.replace`.

A content rule list blocks every direct load to `localhost`, `*.localhost`, `127.x.x.x` and `[::1]`, except the stand-in. A load that the script misses fails and never reaches a server on the phone. The webview compiles the rules before it exists and fails closed when they do not compile. [Webview](../../apps/mobile/modules/cocode-preview-tunnel/ios/CoCodeTunnelWebView.swift)

[criterion:TUNNEL-LOOPBACK-ROUTED] Script-made requests and element URLs that name `127.0.0.1`, `[::1]`, `localhost` or `*.localhost` go to the stand-in, and other URLs stay unchanged.

[criterion:TUNNEL-LOOPBACK-BLOCKED] A direct load to a loopback host other than the stand-in is blocked, and a load to the stand-in is not.

#### Formal claim

`TunnelLoad` routes a script load to the stand-in when it names loopback. A static load keeps its host. `TunnelDestination` sends the stand-in to the environment and blocks loopback. `TunnelScriptRouted` holds: a script load to loopback reaches the environment. `TunnelNeverPhone` holds: no load reaches the phone.

#### Category composition

The `pageScript` arrow maps a script-made URL to its routed URL with the same rule as `standIn`. The `blockingRules` arrow maps a request URL to blocked or allowed. `blockingRules` after `pageScript` allows only stand-in and non-loopback URLs, so no loopback request leaves the webview.

#### Implementation correspondence

`TunnelRouted` maps to `route` in `CoCodeLoopback.pageScript`. `TunnelDestination` maps to the proxy configuration for the stand-in and to `CoCodeLoopback.blockingRules` for loopback. The subframe path in `decidePolicyFor` is outside the model.

#### Verification

The runner loads the page script in a macOS WKWebView behind a test recorder. It records the URLs that fetch, a `Request`, XMLHttpRequest, WebSocket, EventSource, an iframe, an image and a link receive. It then compiles the rules and opens `127.0.0.1`, `[::1]`, `localhost`, `app.localhost` and the stand-in. The four loopback hosts fail with WebKit error 104, and the stand-in fails only to connect. Before the change, the routed URLs stayed literal and nothing was blocked.

### D4. An unroutable load shows a notice that offers the streamed browser

The page script listens for load errors in the capture phase. It reports each element load that names loopback outside the stand-in, such as a parser-loaded image. On a stand-in that is not a secure context, it also reports the first use of `crypto.subtle`, `crypto.randomUUID`, the clipboard or service workers. The webview sends `onUnroutable` with the reason and the URL.

`LocalPreviewScreen` shows a notice. From a streamed tab, its action opens that tab. From a thread or the inspector pane, it opens a streamed tab at the page. From a deep link with no thread, it shows the text only. [Local preview screen](../../apps/mobile/src/features/browser/LocalPreviewRouteScreen.tsx)

[criterion:TUNNEL-UNROUTABLE-NOTICE] A static loopback load and secure-context use on an untrusted stand-in reach the app as unroutable loads.

#### Formal claim

A blocked load in the model is a static load that names loopback. The page reports each blocked load once, so the notice follows every load that `TunnelNeverPhone` stops. The model does not follow the notice action.

#### Category composition

The `report` arrow maps a blocked element load to an unroutable load with the reason `loopback`. It maps a secure-context use on an untrusted stand-in to the reason `insecure`. The `onUnroutable` arrow maps the report to the shown URL with `shown`.

#### Implementation correspondence

`report` maps to the error listener and the secure-context getters in `CoCodeLoopback.pageScript`. `CoCodeLoopbackReports` parses the message and sends `onUnroutable`. `TunnelWebView` keeps only the known reasons, and `LocalPreviewScreen` chooses the action from its `streamedFrom` source.

#### Verification

The runner loads a stand-in page with a static loopback image and the rules. It also loads an untrusted stand-in page that reads `crypto.subtle` and `navigator.clipboard`. The message handler receives one `loopback` report and one `insecure` report. The step 12 script sent no reports. The mobile typecheck covers the route params and the notice. The iOS simulator walk of the notice action passes (see ADR 0033 D1); a real iPhone TestFlight walk remains open.
