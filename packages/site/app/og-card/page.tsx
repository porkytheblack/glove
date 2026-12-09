import { notFound } from "next/navigation";
import { GloveLogo } from "@/components/glove-logo";
import { ogCard } from "@/lib/og";
import { OgBackdropCanvas } from "./backdrop";

// The page scripts/og/render.mjs photographs. Not linked, not indexed.
export const metadata = { title: "Social card", robots: { index: false, follow: false } };

/** Long titles step down so every card fills the same block. */
function titleSize(title: string): number {
  if (title.length <= 26) return 92;
  if (title.length <= 44) return 76;
  if (title.length <= 70) return 62;
  return 52;
}

export default async function OgCardPage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const { id = "home" } = await searchParams;
  const card = ogCard(id);
  if (!card) notFound();

  return (
    <div id="og-card" className="og-card">
      <OgBackdropCanvas backdrop={card.backdrop} seed={card.seed} />
      <div className="og-scrim" />
      <div className="og-body">
        <div className="og-brand">
          <GloveLogo className="og-logo" />
          <span>{card.brand ?? "Glove"}</span>
        </div>
        <div className="og-words">
          {card.kicker && <div className="og-kicker">{card.kicker}</div>}
          <h1 style={{ fontSize: titleSize(card.title) }}>{card.title}</h1>
          {card.sub && <p>{card.sub}</p>}
        </div>
        {/* Keeps the words centred between the mark and the foot when there is no address. */}
        <div className="og-foot">{card.address ? "glove.dterminal.net" : "\u00a0"}</div>
      </div>
    </div>
  );
}
