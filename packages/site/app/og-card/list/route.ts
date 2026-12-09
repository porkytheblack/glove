import { ogCards } from "@/lib/og";

/** Every card id, for scripts/og/render.mjs. */
export function GET() {
  return Response.json(ogCards.map((card) => card.id));
}
