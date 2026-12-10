import type { createFoundryClient } from "glove-foundry/client";
import { confirmationKey, type Bag, type Confirmation } from "./bag.js";

type Foundry = Pick<ReturnType<typeof createFoundryClient>, "putWorkspaceEntry" | "resolveApproval">;
type CheckoutApproval = { readonly id: string; readonly conversationId: string; readonly toolCallUid?: string };

/** What is stored when the customer confirms `seen` for `approval`. */
export function confirmationFor(approval: CheckoutApproval, seen: Bag): Confirmation {
  return {
    approvalId: approval.id,
    // An approval that names no call confirms nothing: checkout matches on this.
    callUid: approval.toolCallUid ?? "",
    lines: seen.lines.map((line) => ({ productId: line.productId, qty: line.qty, ...(line.for ? { for: line.for } : {}) })),
    confirmedAt: new Date().toISOString(),
  };
}

/**
 * Approve a checkout for the bag the customer was shown. The confirmed lines
 * are stored first, then the approval is resolved: checkout reads them back
 * and orders only that bag. Resolving the approval alone (from the inspector
 * or the Foundry API) therefore orders nothing.
 *
 * The stored lines name the checkout call the approval is for, and checkout
 * accepts them only as that call. So they cannot serve another checkout, even
 * if this approval was answered elsewhere in the meantime and a new checkout
 * is already waiting. In that case resolving fails and the lines are
 * withdrawn.
 */
export async function confirmCheckout(
  foundry: Foundry,
  workspaceId: string,
  approval: CheckoutApproval,
  seen: Bag,
): Promise<void> {
  const key = confirmationKey(approval.conversationId);
  await foundry.putWorkspaceEntry(workspaceId, key, confirmationFor(approval, seen));
  try {
    await foundry.resolveApproval(approval.id, "approve");
  } catch (error) {
    await foundry.putWorkspaceEntry(workspaceId, key, null).catch(() => undefined);
    throw error;
  }
}
