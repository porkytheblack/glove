import type { createFoundryClient } from "glove-foundry/client";
import { confirmationKey, type Bag, type Confirmation } from "./bag.js";

type Foundry = Pick<ReturnType<typeof createFoundryClient>, "putWorkspaceEntry" | "resolveApproval">;

/**
 * Approve a checkout for the bag the customer was shown. The confirmed lines
 * are stored first, then the approval is resolved: checkout reads them back
 * and orders only that bag. Resolving the approval alone (from the inspector
 * or the Foundry API) therefore orders nothing.
 */
export async function confirmCheckout(
  foundry: Foundry,
  workspaceId: string,
  approval: { readonly id: string; readonly conversationId: string },
  seen: Bag,
): Promise<void> {
  const confirmation: Confirmation = {
    approvalId: approval.id,
    lines: seen.lines.map((line) => ({ productId: line.productId, qty: line.qty, ...(line.for ? { for: line.for } : {}) })),
    confirmedAt: new Date().toISOString(),
  };
  await foundry.putWorkspaceEntry(workspaceId, confirmationKey(approval.conversationId), confirmation);
  await foundry.resolveApproval(approval.id, "approve");
}
