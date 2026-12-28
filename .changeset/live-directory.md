---
"glove-vfs": minor
---

`liveDirectory(dir)` is a real directory that is written to directly. Each change is on disk when the call returns, and each file is replaced whole, so several processes can work in one directory.

`hostDirectory` is now a layer over it, which puts four things right:

- A directory that was removed and made again is empty. Its old files came back before, also on disk after `commit()`.
- `commit()` replaces each file whole. A crash in the middle no longer leaves half of one.
- A link that leads up to a directory it lies in no longer makes `files()` list the same files over and over. Linked directories are listed, and their files only where they lie.
- `commit()` no longer writes through a link that leads out of the directory to something that isn't there yet.
