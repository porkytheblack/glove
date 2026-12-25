---
"glove-execution": minor
---

`cdpBrowser` (`glove-execution/cdp`) drives any Chrome over the DevTools Protocol, given a `CdpSessionSource`: Kuiper's browser is now one such source, and a host can bring its own, such as a Chrome running on the same machine. The browser guard now sees every hop of a redirect, not only the first URL, and `BrowserRequest.from` says which page a navigation leaves (or which URL redirected). `kuiperBrowser` keeps its options and behaviour.
