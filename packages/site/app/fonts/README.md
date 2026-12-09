# Fonts

Self-hosted so the site builds without reaching Google Fonts. `next/font/google`
downloads at build time, and an extensionless font address from Google crashes
Next 15's loader ([vercel/next.js#99114](https://github.com/vercel/next.js/issues/99114)).

| File | Family | Coverage |
| --- | --- | --- |
| `dm-sans-latin.woff2` | DM Sans, variable weight, normal | Google Fonts `latin` subset |
| `dm-sans-latin-italic.woff2` | DM Sans, variable weight, italic | Google Fonts `latin` subset |
| `jetbrains-mono-latin.woff2` | JetBrains Mono, variable weight, normal | Google Fonts `latin` subset |

These are the files Google Fonts serves for the `latin` subset, the only
subset the site preloaded before. Text outside it falls back to the system font.

Both families are licensed under the SIL Open Font License 1.1
(https://openfontlicense.org):

- DM Sans: Copyright 2014 The DM Sans Project Authors (https://github.com/googlefonts/dm-fonts)
- JetBrains Mono: Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)
