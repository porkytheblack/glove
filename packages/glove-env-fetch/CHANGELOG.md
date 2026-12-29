# glove-env-fetch

## 2.0.1

### Patch Changes

- Updated dependencies []:
  - glove-working-environment@0.8.1
  - glove-env-secret@2.0.1

## 2.0.0

### Patch Changes

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-working-environment@0.8.0
  - glove-env-secret@2.0.0

## 1.0.0

### Patch Changes

- Updated dependencies [[`653c3f5`](https://github.com/porkytheblack/glove/commit/653c3f54c231675da30afe62725d53e2855261a9), [`331ce80`](https://github.com/porkytheblack/glove/commit/331ce80da3eb0a4b313311d6628a87299b209cc4)]:
  - glove-working-environment@0.7.0
  - glove-env-secret@1.0.0

## 0.1.0

### Minor Changes

- [#168](https://github.com/porkytheblack/glove/pull/168) [`6a2980c`](https://github.com/porkytheblack/glove/commit/6a2980c368b2d6351310444d676c50553e148553) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Add HTTP requests, VFS downloads and uploads with developer-controlled domain
  allowlists/denylists, origin restrictions, redirect checks, JSON, URL-encoded
  forms, multipart uploads, bounded response streaming and host-configured
  credential aliases. Bound policy/credential resolution and HTTP work with host
  deadlines and cancellation, recheck each redirect, and prevent late results or
  overlapping requests from overwriting response files. Add a host-backed keystore
  with per-environment in-memory defaults, a pluggable persistent-store contract,
  scoped key names, references, and explicit opt-in for revealing or writing
  secret values. Keep stored secrets out of VFS snapshots and permit fetch to
  resolve credentials directly from the host keystore.

  Block non-public IP destinations by default, validate every DNS answer at socket
  lookup time, and require exact private-network origin opt-ins. Refuse HTTPS
  downgrades and insecure credential configuration, bound headers/concurrency,
  and expose a live AdapterContext.signal that aborts host capabilities when a
  run ends, including timeout, worker failure and environment shutdown.

  Ship HTTP and keystore recipes in the environment's /skills directory and a
  host setup/persistence guide with the core package. Update repository skills,
  Foundry documentation, website guides and LLM reference text to describe explicit
  network capabilities, credential grants and cancellation consistently.

### Patch Changes

- Updated dependencies [[`6a2980c`](https://github.com/porkytheblack/glove/commit/6a2980c368b2d6351310444d676c50553e148553)]:
  - glove-env-secret@0.1.0
  - glove-working-environment@0.6.1
