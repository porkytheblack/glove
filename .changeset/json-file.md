---
"glove-core": minor
---

New `glove-core/json-file`: one JSON value kept in a file, for the file store of a package. `new JsonFile(path).update((current) => ({ next, result }))` reads, changes and replaces it in one step that no other process can come between; a crash leaves the old value or the new one, never half of each.
