import { defineAgent } from "../../../../src/index.js";

export default defineAgent({ description: "Has a process to itself", run: async () => ({ pid: process.pid }) });
