import { sameBag, type Bag } from "../../../../lib/bag";
import { confirmCheckout } from "../../../../lib/confirmation";
import { SHOP } from "../../../../lib/shop";
import { foundry, unavailable } from "../../../lib/server/foundry";
import { visitOf } from "../../../lib/server/visit";

/**
 * The customer's answer to a checkout: confirm or decline. A confirmation
 * carries the bag they were shown (`seen`); if the stored bag is not exactly
 * that, line for line, nothing is approved and they are asked to look again.
 * So a card drawn from a stale or failed refresh cannot place an order.
 *
 * The confirmed lines are stored with the approval's answer, and checkout
 * compares them with the bag once more before it orders. That second check is
 * what covers an answer that reaches the run late.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const { decision, seen } = (await request.json()) as { decision?: string; seen?: Bag };
  if (decision !== "approve" && decision !== "deny") {
    return Response.json({ error: 'decision must be "approve" or "deny".' }, { status: 400 });
  }
  try {
    const approval = await foundry().approval(id);
    if (approval.workspaceId !== SHOP.workspaceId) return Response.json({ error: "Not found." }, { status: 404 });
    if (decision === "approve") {
      // Only a checkout that is still waiting can be confirmed. Anything
      // else would leave confirmed lines behind with no checkout to use them.
      if (approval.toolName !== "checkout" || approval.status !== "pending") {
        return Response.json({ error: "That checkout is no longer waiting. Ask the barista to check out again." }, { status: 409 });
      }
      // Foundry keeps an approval open after its run stops waiting, and a
      // late answer resumes in a new run, behind anything sent since. The
      // card can no longer be answered then; the customer checks out again.
      if (approval.suspendedAt) {
        return Response.json({ error: "That confirmation timed out. Ask the barista to check out again." }, { status: 409 });
      }
      const bag = (await visitOf(approval.conversationId)).bag;
      if (!Array.isArray(seen?.lines) || !sameBag(seen, bag)) {
        return Response.json({ error: "Your bag changed. Check the order and confirm again." }, { status: 409 });
      }
      await confirmCheckout(foundry(), SHOP.workspaceId, approval, seen);
      return Response.json({ ok: true });
    }
    await foundry().resolveApproval(id, decision);
    return Response.json({ ok: true });
  } catch (error) {
    return unavailable(error);
  }
}
