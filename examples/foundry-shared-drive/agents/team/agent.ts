import {
  ToolCallRefused,
  canWrite,
  recordOwnershipOf,
  type ToolCallContext,
  type ToolResultData,
} from "glove-core";
import { composeAgent, defineAgent } from "glove-foundry";
import { z } from "zod";
import { readDrive, writeDrive, type DriveDocument } from "../../lib/drive.js";
import { FileStore } from "../../lib/file-store.js";
import { clientList, payroll, styleGuide } from "../../lib/memory.js";
import { model } from "../../lib/model.js";

/** Whose each document is, to this call: Foundry answers from the records it saw created. */
const ownership = (call: ToolCallContext | undefined, documents: ReadonlyArray<DriveDocument>) =>
  recordOwnershipOf(call, documents.map((document) => ({ app: "drive", id: document.id })));

/** A call from a child, or from anything under one: someone outside the team. */
const outside = (call: ToolCallContext | undefined) => (call?.actor?.parents?.length ?? 0) > 0;

const WITHHELD = "[withheld]";

/**
 * The team's drive agent. The same definition runs the team's own instance
 * and every child sent out from it; Foundry tells them apart on every call
 * (`call.actor`) and hides what a child was not granted.
 */
export default defineAgent({
  description: "Keeps the team's shared drive",
  systemPrompt: [
    "You keep the team's shared drive.",
    "List, open, write and edit documents with your tools. Never make up a document.",
  ].join("\n"),
  components: composeAgent(styleGuide, clientList, payroll),
  memory: [styleGuide, clientList, payroll],
  model: () => model(),
  store: ({ conversationId }) => new FileStore(conversationId),
  tools: [
    {
      name: "list_documents",
      description: "List the documents in the drive",
      inputSchema: z.object({}),
      access: "read",
      async do() {
        return { status: "success", data: readDrive().map(({ id, title, confidential }) => ({ id, title, ...(confidential ? { confidential } : {}) })) };
      },
      // OMIT: a confidential document is left out of the list altogether.
      // Someone outside the team does not learn that it exists.
      async redact(result: ToolResultData, { call }: { call: ToolCallContext }) {
        if (!outside(call)) return result;
        const listed = result.data as Array<{ id: string; title: string; confidential?: boolean }>;
        return { ...result, data: listed.filter((document) => !document.confidential) };
      },
    },
    {
      name: "get_document",
      description: "Open one document by id",
      inputSchema: z.object({ id: z.string() }),
      access: "read",
      async do(input: { id: string }) {
        const document = readDrive().find((candidate) => candidate.id === input.id);
        if (!document) return { status: "error", data: null, message: `No document ${input.id}.` };
        return { status: "success", data: document };
      },
      // MASK: the document comes back with the same fields, some withheld.
      // Asked for by id, it is acknowledged; its contents are not shown.
      async redact(result: ToolResultData, { call }: { call: ToolCallContext }) {
        if (result.status !== "success" || !outside(call)) return result;
        const document = result.data as DriveDocument;
        if (document.confidential) return { ...result, data: { id: document.id, title: WITHHELD, body: WITHHELD, confidential: true } };
        const [owned] = await ownership(call, [document]);
        // Working notes are the author's: read "all" shows the body, not them.
        return { ...result, data: owned === "mine" ? document : { ...document, ...(document.notes ? { notes: WITHHELD } : {}) } };
      },
    },
    {
      name: "create_document",
      description: "Write a new document",
      inputSchema: z.object({ title: z.string(), body: z.string(), notes: z.string().optional() }),
      access: "write",
      async do(input: { title: string; body: string; notes?: string }) {
        const drive = readDrive();
        const document: DriveDocument = { id: `doc_${drive.length + 1}`, title: input.title, body: input.body, ...(input.notes ? { notes: input.notes } : {}) };
        writeDrive([...drive, document]);
        // Reporting the record as created is all it takes for Foundry to
        // remember that this instance wrote it. Nothing is stamped on the file.
        return { status: "success", data: document, records: [{ app: "drive", id: document.id, action: "created" }] };
      },
    },
    {
      name: "edit_document",
      description: "Replace a document's body",
      inputSchema: z.object({ id: z.string(), body: z.string() }),
      access: "write",
      async do(input: { id: string; body: string }, _display: unknown, _glove: unknown, _signal: unknown, _selection: unknown, call?: ToolCallContext) {
        const drive = readDrive();
        const document = drive.find((candidate) => candidate.id === input.id);
        if (!document) return { status: "error", data: null, message: `No document ${input.id}.` };
        // "Write mine": only what this instance wrote. Throwing refuses the
        // call; Foundry tells the model and reports it to the parent.
        const [owned] = await ownership(call, [document]);
        if (!canWrite(call?.actor?.access, owned!)) {
          throw new ToolCallRefused(`${input.id} is not a document you wrote, so you cannot edit it.`);
        }
        const edited = { ...document, body: input.body };
        writeDrive(drive.map((candidate) => candidate.id === document.id ? edited : candidate));
        return { status: "success", data: edited, records: [{ app: "drive", id: document.id, action: "updated" }] };
      },
    },
    {
      name: "delete_document",
      description: "Delete a document",
      inputSchema: z.object({ id: z.string() }),
      // A write: with write "none" Glove refuses it before it runs. The tool
      // does not check anything itself.
      access: "write",
      async do(input: { id: string }) {
        const drive = readDrive();
        if (!drive.some((candidate) => candidate.id === input.id)) return { status: "error", data: null, message: `No document ${input.id}.` };
        writeDrive(drive.filter((candidate) => candidate.id !== input.id));
        return { status: "success", data: `Deleted ${input.id}.`, records: [{ app: "drive", id: input.id, action: "deleted" }] };
      },
    },
  ],
});
