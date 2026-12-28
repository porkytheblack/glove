import { z } from "zod";

export const moreTools = [{ name: "add_note", description: "Add a note", inputSchema: z.object({ text: z.string() }), async do() { return { status: "success" as const, data: "noted" }; } }];
