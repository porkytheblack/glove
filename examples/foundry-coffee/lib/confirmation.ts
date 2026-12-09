import type { createFoundryClient } from "glove-foundry/client";
import { confirmationKey, type Bag, type Confirmation } from "./bag.js";

type Foundry = Pick<ReturnType<typeof createFoundryClient>, "putWorkspaceEntry" | "resolveApproval">;

/**
 * Approve a checkout for the bag the customer was shown. The confirmed lines
 * are stored first, then the approval is resolved: checkout reads them back
 * and orders only that bag. Resolving the approval alone (from the inspector
 * or the Foundry API) therefore orders nothing.
 *
 * If the approval cannot be resolved (it was answered elsewhere meanwhile),
 * the confirmation is withdrawn, so it cannot serve a later checkout.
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
  const key = confirmationKey(approval.conversationId);
  await foundry.putWorkspaceEntry(workspaceId, key, confirmation);
  try {
    await foundry.resolveApproval(approval.id, "approve");
  } catch (error) {
    await foundry.putWorkspaceEntry(workspaceId, key, null).catch(() => undefined);
    throw error;
  }
}
