(() => {
  // Runs in the page. Measures structure, visualisations, text and contrast.
  const MIN_W = 160, MIN_H = 100;
  const box = (el) => el.getBoundingClientRect();
  const visible = (el) => {
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) return false;
    const r = box(el);
    return r.width > 0 && r.height > 0;
  };
  const describe = (el) => {
    const id = el.id ? `#${el.id}` : "";
    const cls = typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
    const r = box(el);
    return `${el.tagName.toLowerCase()}${id}${cls} ${Math.round(r.width)}x${Math.round(r.height)}`;
  };
  const doc = document.documentElement;
  const overflow = Math.max(doc.scrollWidth, document.body ? document.body.scrollWidth : 0) - window.innerWidth;
  // Elements reaching past the right edge, for the evidence.
  const wide = [];
  if (overflow > 1) {
    for (const el of document.body.querySelectorAll("*")) {
      const r = box(el);
      if (r.right > window.innerWidth + 1 && r.width > 0 && visible(el)) { wide.push(describe(el)); if (wide.length >= 5) break; }
    }
  }
  const h1 = [...document.querySelectorAll("h1")].filter(visible).length;
  const h1All = document.querySelectorAll("h1").length;
  const sectionsWithHeading = [...document.querySelectorAll("section, article")].filter((s) => s.querySelector("h2, h3") && visible(s)).length;
  const h2 = [...document.querySelectorAll("h2")].filter(visible).length;

  // Visualisations.
  const viz = [];
  const counted = [];
  const insideCounted = (el) => counted.some((c) => c !== el && c.contains(el));
  const addViz = (el, kind, detail) => {
    if (insideCounted(el)) return;
    for (let i = counted.length - 1; i >= 0; i--) if (el.contains(counted[i])) { counted.splice(i, 1); viz.splice(i, 1); }
    counted.push(el);
    viz.push({ kind, element: describe(el), detail });
  };
  for (const svg of document.querySelectorAll("svg")) {
    if (svg.parentElement && svg.parentElement.closest("svg")) continue;
    const r = box(svg);
    if (r.width < MIN_W || r.height < MIN_H || !visible(svg)) continue;
    const shapes = svg.querySelectorAll("rect, path, circle, line, polyline, polygon, ellipse").length;
    if (shapes >= 3) addViz(svg, "svg", `${shapes} shapes`);
  }
  for (const canvas of document.querySelectorAll("canvas")) {
    const r = box(canvas);
    if (r.width < MIN_W || r.height < MIN_H || !visible(canvas)) continue;
    let drawn = false;
    try { drawn = canvas.toDataURL("image/png").length > 3000; } catch (e) { drawn = true; }
    if (drawn) addViz(canvas, "canvas", "drawn");
  }
  for (const img of document.querySelectorAll("img")) {
    const r = box(img);
    if (r.width < MIN_W || r.height < MIN_H || !visible(img)) continue;
    const label = `${img.getAttribute("alt") || ""} ${img.getAttribute("src") || ""} ${img.getAttribute("aria-label") || ""}`;
    if (/\.svg(\?|#|$)/i.test(img.getAttribute("src") || "") || /chart|graph|plot|diagram|figure|visuali|map|bar|trend/i.test(label)) addViz(img, "img", label.trim().slice(0, 80));
  }
  // CSS charts: boxes without text, with a fill, sharing a left edge (with different widths) or a bottom (with different heights).
  const fillOf = (s) => (s.backgroundColor && !/rgba\(0, 0, 0, 0\)|transparent/.test(s.backgroundColor)) || (s.backgroundImage && s.backgroundImage !== "none");
  const bars = [];
  for (const el of document.body.querySelectorAll("*")) {
    if (el.closest("svg")) continue;
    // A bar may carry its own short value label ("70%").
    if ((el.textContent || "").trim().length > 12) continue;
    const r = box(el);
    if (r.width < 2 || r.height < 2 || r.width * r.height < 40 || r.width > window.innerWidth * 0.95) continue;
    const s = getComputedStyle(el);
    if (!fillOf(s) || !visible(el)) continue;
    bars.push({ el, r, conic: /conic-gradient/.test(s.backgroundImage) });
  }
  const distinct = (values) => { const v = [...values].sort((a, b) => a - b); let n = 0, last = -Infinity; for (const x of v) { if (x - last > 2) { n++; last = x; } } return n; };
  const candidates = new Map();
  for (const bar of bars) {
    let a = bar.el.parentElement;
    for (let depth = 0; a && depth < 5; depth++, a = a.parentElement) {
      if (!candidates.has(a)) candidates.set(a, []);
      candidates.get(a).push(bar);
    }
  }
  const cssCharts = [];
  for (const [container, members] of candidates) {
    if (members.length < 3) continue;
    const r = box(container);
    if (r.width < MIN_W || r.height < 60) continue;
    let ok = false;
    const byLeft = new Map(), byBottom = new Map();
    for (const m of members) {
      const l = Math.round(m.r.left / 3), b = Math.round(m.r.bottom / 3);
      byLeft.set(l, [...(byLeft.get(l) || []), m]);
      byBottom.set(b, [...(byBottom.get(b) || []), m]);
    }
    for (const group of byLeft.values()) if (group.length >= 3 && distinct(group.map((m) => m.r.width)) >= 3) ok = true;
    for (const group of byBottom.values()) if (group.length >= 3 && distinct(group.map((m) => m.r.height)) >= 3) ok = true;
    if (ok) cssCharts.push(container);
  }
  // The innermost containers only.
  for (const c of cssCharts) if (!cssCharts.some((o) => o !== c && c.contains(o))) addViz(c, "css", "bars");
  for (const bar of bars) if (bar.conic && bar.r.width >= 80 && bar.r.height >= 80) addViz(bar.el, "css", "conic-gradient");

  const text = (document.body && document.body.innerText) || "";
  const words = (text.match(/\S+/g) || []).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

  // Contrast of a sample of text against its background.
  const parse = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const backgroundOf = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.backgroundImage && s.backgroundImage !== "none") return null;
      const c = parse(s.backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
    }
    let base = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
    return base;
  };
  const samples = [];
  let unknown = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  while (walker.nextNode() && samples.length + unknown < 300) {
    const node = walker.currentNode;
    if (!node.textContent.trim()) continue;
    const el = node.parentElement;
    if (!el || seen.has(el) || !visible(el) || el.closest("svg")) continue;
    seen.add(el);
    const s = getComputedStyle(el);
    const fg = parse(s.color);
    const bg = backgroundOf(el);
    if (!fg || !bg) { unknown++; continue; }
    const color = over(fg, bg);
    const L1 = lum(color), L2 = lum(bg);
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const size = parseFloat(s.fontSize);
    const bold = Number(s.fontWeight) >= 700;
    const large = size >= 24 || (size >= 18.66 && bold);
    samples.push({ text: node.textContent.trim().slice(0, 40), ratio: Math.round(ratio * 100) / 100, needed: large ? 3 : 4.5 });
  }
  const images = [...document.querySelectorAll("img")];
  const noAlt = images.filter((img) => !img.hasAttribute("alt")).map((img) => img.getAttribute("src") || "").slice(0, 10);
  const anchors = [...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href"));
  const brokenAnchors = anchors.filter((href) => href && href.startsWith("#") && href.length > 1 && !document.getElementById(decodeURIComponent(href.slice(1))) && !document.getElementsByName(decodeURIComponent(href.slice(1))).length);
  const localLinks = anchors.filter((href) => href && !/^(#|[a-z][a-z0-9+.-]*:|\/\/)/i.test(href));
  const externalHints = [...document.querySelectorAll('link[rel~="preconnect"], link[rel~="dns-prefetch"], link[rel~="preload"], link[rel~="stylesheet"], link[rel~="prefetch"]')]
    .map((l) => l.getAttribute("href") || "").filter((href) => /^(https?:)?\/\//i.test(href) && !href.startsWith(location.origin));
  return {
    overflow, wide, h1, h1All, sectionsWithHeading, h2, viz, words, text,
    contrast: { samples, unknown },
    images: images.length, noAlt, brokenAnchors, localLinks, externalHints,
    height: Math.max(doc.scrollHeight, document.body ? document.body.scrollHeight : 0),
  };
})()
