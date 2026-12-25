---
"glove-execution": minor
---

`cdpBrowser` (`glove-execution/cdp`) drives any Chrome over the DevTools Protocol, given a `CdpSessionSource`: Kuiper's browser is now one such source, and a host can bring its own, such as a Chrome running on the same machine. `kuiperBrowser` keeps its options.

The browser guard, here and in `kuiperBrowser`, now sees every HTTP request the browser makes. It used to see only the first URL of what a page asked for: a redirect could go on to a host the guard refuses, and shared workers and service worker scripts were never put to it. It is asked once per request, and `BrowserRequest.from` says which page a navigation leaves (or which URL redirected). Service workers are now really bypassed for the page's requests. If the guard can't be put in place, the browser can't be used: calls fail with `unguarded` and try again. The README lists what Chrome's DevTools can't stop: a worker's WebSocket, speculative prefetches, WebRTC and WebTransport.
