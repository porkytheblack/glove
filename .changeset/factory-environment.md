---
"glove-foundry": minor
---

Factories take environment variables from Foundry, as a container takes them from whoever runs it. A `factory.yaml` lists them in `env`, with a default or without one, and `{{env.MODEL}}` works anywhere in the file.

- They come from the environment that Foundry runs in, with `.env` and `.env.local`. `factories: { support: { env: { … } } }` in `foundry.config.ts` passes values to one factory alone.
- During a run, the code of a factory's agents finds the same values in `process.env`. `foundry.application.ts` keeps Foundry's own environment.
- Foundry doesn't start while a variable without a default is missing. `glove foundry check` says which, and names the variables that each factory takes. `loadFactory` takes an `env`.
- A place without quotes, such as `maxTurns: {{env.TURNS}}`, now says that it needs them. A name that can't be used says how names are written.
