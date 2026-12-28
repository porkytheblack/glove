---
"glove-foundry": minor
---

A web page of another site can't use Foundry's API any more. A browser sends what a page asks it to, also to `127.0.0.1`, so any page somebody opened while Foundry ran on their computer could write to their agents or decide what those had asked. The server now refuses whatever a page of another site sends to change something. Clients, scripts and the inspector aren't affected.

`FoundryServer` takes `hosts`, the names it is reached by. It then refuses a request that was addressed to any other name, which is what somebody gets who has a name of theirs lead to your computer.
