// The application of a project that has no foundry.application.ts: agents,
// conversations and transcripts in files under .foundry/data.

import { basename, resolve } from "node:path";
import { defineApplication, type FoundryApplication } from "./application.js";
import { fileConversations } from "./file-conversations.js";
import { FileFoundryDataAdapter } from "./file-data.js";

export function applicationInFiles(rootDir: string): FoundryApplication {
  const directory = resolve(rootDir, ".foundry/data");
  return defineApplication({
    name: basename(rootDir) || "agents",
    data: new FileFoundryDataAdapter({ file: resolve(directory, "foundry.json") }),
    conversationStore: fileConversations({ directory: resolve(directory, "conversations") }),
  });
}

/** For the process of a run, which starts in the project's folder. */
export default applicationInFiles(process.cwd());
