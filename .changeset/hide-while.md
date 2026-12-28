---
"glove-execution": minor
---

`hideWhile` on `cdpBrowser` and `kuiperBrowser`: a CSS selector. While something on the page matches it, the model gets no picture, text or script result of that page and can't act on it, and is told to look again soon. A result that was on its way when the match appeared is dropped too. Use it when a program of yours types something into the page that the model shouldn't see: mark the field first, and take the mark away when nothing of it is left.
