import {
  ToolCallRefused,
  canRead,
  recordOwnershipOf,
  type ToolCallContext,
  type ToolResultData,
} from "glove-core";
import { defineAgent } from "glove-foundry";
import { z } from "zod";
import { readExpenses, writeExpenses, type Expense } from "../../lib/expenses.js";
import { FileStore } from "../../lib/file-store.js";
import { model } from "../../lib/model.js";

/** Who filed each expense, to this call: Foundry answers from the records it saw created. */
const ownership = (call: ToolCallContext | undefined, expenses: ReadonlyArray<Expense>) =>
  recordOwnershipOf(call, expenses.map((expense) => ({ app: "expenses", id: expense.id })));

/** "Write mine": a child may only change what it filed itself. */
async function assertMine(call: ToolCallContext | undefined, expense: Expense, verb: string): Promise<void> {
  const [owned] = await ownership(call, [expense]);
  if (call?.actor?.access?.write === "mine" && owned !== "mine") {
    throw new ToolCallRefused(`${expense.id} is not an expense you filed, so you cannot ${verb} it.`);
  }
}

/**
 * The team's bookkeeper, and every child it sends out (one per contractor).
 * The tools never check grants by name: Foundry hides what a child has no
 * grant for and passes the dials on each call; the tools apply "mine".
 */
export default defineAgent({
  description: "Files and tidies the team's expenses",
  systemPrompt: [
    "You keep the team's expense sheet.",
    "File, correct and list expenses with your tools. Never invent amounts.",
  ].join("\n"),
  model: () => model(),
  store: ({ conversationId }) => new FileStore(conversationId),
  tools: [
    {
      name: "list_expenses",
      description: "List the expenses on the sheet",
      inputSchema: z.object({}),
      access: "read",
      async do() {
        return { status: "success", data: readExpenses() };
      },
      // What this call may not read in full keeps only its id: a contractor
      // sees that other expenses exist, not what they were or what they cost.
      async redact(result: ToolResultData, { call }: { call: ToolCallContext }) {
        const expenses = result.data as Expense[];
        const owned = await ownership(call, expenses);
        return {
          ...result,
          data: expenses.map((expense, index) => canRead(call.actor?.access, owned[index]!)
            ? expense
            : { id: expense.id, private: true }),
        };
      },
    },
    {
      name: "add_expense",
      description: "File an expense",
      inputSchema: z.object({ description: z.string(), amount: z.number().positive() }),
      access: "write",
      async do(input: { description: string; amount: number }) {
        const sheet = readExpenses();
        const expense: Expense = { id: `exp_${sheet.length + 1}`, description: input.description, amount: input.amount };
        writeExpenses([...sheet, expense]);
        // Reporting the record as created is all it takes: Foundry claims it
        // for the acting instance, in the application's recordOwners.
        return { status: "success", data: expense, records: [{ app: "expenses", id: expense.id, action: "created" }] };
      },
    },
    {
      name: "edit_expense",
      description: "Correct an expense's amount",
      inputSchema: z.object({ id: z.string(), amount: z.number().positive() }),
      access: "write",
      async do(input: { id: string; amount: number }, _display: unknown, _glove: unknown, _signal: unknown, _selection: unknown, call?: ToolCallContext) {
        const sheet = readExpenses();
        const expense = sheet.find((candidate) => candidate.id === input.id);
        if (!expense) return { status: "error", data: null, message: `No expense ${input.id}.` };
        await assertMine(call, expense, "edit");
        const edited = { ...expense, amount: input.amount };
        writeExpenses(sheet.map((candidate) => candidate.id === expense.id ? edited : candidate));
        return { status: "success", data: edited, records: [{ app: "expenses", id: expense.id, action: "updated" }] };
      },
    },
    {
      name: "delete_expense",
      description: "Withdraw an expense",
      inputSchema: z.object({ id: z.string() }),
      access: "write",
      async do(input: { id: string }, _display: unknown, _glove: unknown, _signal: unknown, _selection: unknown, call?: ToolCallContext) {
        const sheet = readExpenses();
        const expense = sheet.find((candidate) => candidate.id === input.id);
        if (!expense) return { status: "error", data: null, message: `No expense ${input.id}.` };
        await assertMine(call, expense, "delete");
        writeExpenses(sheet.filter((candidate) => candidate.id !== expense.id));
        return { status: "success", data: `Withdrew ${expense.id}.`, records: [{ app: "expenses", id: expense.id, action: "deleted" }] };
      },
    },
  ],
});
