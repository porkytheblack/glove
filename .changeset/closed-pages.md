---
"glove-execution": patch
---

A browser with `hideWhile` goes on with the page that is there now when the one before was closed a moment ago. Until Chrome had said that a page was gone, `observe`, `evaluate`, `navigate` and the others failed with `browser_failed`, such as right after a sign-in tool closed a page that kept showing the password.
