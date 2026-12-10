"""Structure of a PDF for the studio-report check: pages, text, images and
vector drawings, and the regions that look like charts.

Usage: python3 -I pdf_probe.py <file.pdf>   (prints one JSON object)

Charts are found two ways, from the page content streams (Form XObjects
followed, with their matrices):

* raster: an image XObject (or inline image) drawn at least 100 x 60 pt
  from at least 100 x 60 pixels. A matplotlib PNG or a canvas printed by
  Chromium lands here; so would a photo or a logo that large.
* vector: painted paths are grouped into clusters (bounding boxes that
  touch within 8 pt). A cluster of at least 100 x 60 pt is a chart when it
  has bars (at least three filled boxes sharing a baseline or a left edge
  with at least three different lengths), a pie or donut (at least three
  curved fills that overlap each other), or lines (at least three diagonal
  segments in stroked paths, or a filled polygon with them: an area chart).
  Table borders, zebra rows, cards and rules have none of these.
"""
import json
import math
import sys

from pypdf import PdfReader
from pypdf.generic import ContentStream

MIN_W, MIN_H = 100.0, 60.0
MIN_PX_W, MIN_PX_H = 100, 60
MARGIN = 8.0


def mul(a, b):
    # 3x3 affine matrices as 6-tuples (a b c d e f), row vector convention as in PDF.
    return (
        a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
        a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
        a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
    )


def apply(m, x, y):
    return (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])


def nums(operands, n):
    try:
        return [float(v) for v in operands[:n]]
    except (TypeError, ValueError):
        return None


class Collector:
    def __init__(self, reader):
        self.reader = reader
        self.paths = []      # painted paths
        self.images = []     # drawn images
        self.forms_seen = 0

    def run(self, content, resources, ctm, depth=0):
        if depth > 12:
            return
        try:
            ops = ContentStream(content, self.reader).operations
        except Exception:
            return
        stack = []
        state = {"ctm": ctm, "fill": (0.0,), "stroke": (0.0,)}
        path = []            # list of subpaths; each a list of (x, y) device points
        segs = {"diag": 0, "axis": 0, "curves": 0}
        rects = []
        for operands, op in ops:
            op = op.decode("latin-1") if isinstance(op, bytes) else str(op)
            if op == "q":
                stack.append(dict(state))
            elif op == "Q":
                if stack:
                    state = stack.pop()
            elif op == "cm":
                m = nums(operands, 6)
                if m:
                    state["ctm"] = mul(tuple(m), state["ctm"])
            elif op in ("rg", "g", "k", "sc", "scn"):
                v = nums(operands, len(operands))
                if v:
                    state["fill"] = tuple(v)
            elif op in ("RG", "G", "K", "SC", "SCN"):
                v = nums(operands, len(operands))
                if v:
                    state["stroke"] = tuple(v)
            elif op == "m":
                p = nums(operands, 2)
                if p:
                    path.append([apply(state["ctm"], *p)])
            elif op == "l":
                p = nums(operands, 2)
                if p:
                    q = apply(state["ctm"], *p)
                    if not path:
                        path.append([q])
                    else:
                        a = path[-1][-1]
                        dx, dy = abs(q[0] - a[0]), abs(q[1] - a[1])
                        if dx > 0.5 and dy > 0.5:
                            segs["diag"] += 1
                        else:
                            segs["axis"] += 1
                        path[-1].append(q)
            elif op in ("c", "v", "y"):
                p = nums(operands, len(operands))
                if p and path:
                    pts = [apply(state["ctm"], p[i], p[i + 1]) for i in range(0, len(p) - 1, 2)]
                    path[-1].extend(pts)
                    segs["curves"] += 1
            elif op == "re":
                r = nums(operands, 4)
                if r:
                    x, y, w, h = r
                    corners = [apply(state["ctm"], x, y), apply(state["ctm"], x + w, y), apply(state["ctm"], x + w, y + h), apply(state["ctm"], x, y + h)]
                    path.append(corners)
                    segs["axis"] += 4
            elif op == "h":
                pass
            elif op in ("S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "n"):
                if op != "n" and path:
                    pts = [pt for sub in path for pt in sub]
                    xs = [pt[0] for pt in pts]
                    ys = [pt[1] for pt in pts]
                    fill = op not in ("S", "s")
                    stroke = op in ("S", "s", "B", "B*", "b", "b*")
                    white = fill and not stroke and is_white(state["fill"])
                    self.paths.append({
                        "bbox": [min(xs), min(ys), max(xs), max(ys)],
                        "fill": fill and not white,
                        "stroke": stroke,
                        "diag": segs["diag"],
                        "curves": segs["curves"],
                        "boxy": segs["curves"] == 0 and segs["diag"] == 0,
                        "subpaths": len(path),
                    })
                path = []
                segs = {"diag": 0, "axis": 0, "curves": 0}
            elif op == "Do":
                name = operands[0] if operands else None
                xobjects = resources.get("/XObject") if resources else None
                try:
                    xobjects = xobjects.get_object() if xobjects is not None else None
                    xo = xobjects[name].get_object() if xobjects is not None and name in xobjects else None
                except Exception:
                    xo = None
                if xo is None:
                    continue
                sub = xo.get("/Subtype")
                if sub == "/Image":
                    self.add_image(state["ctm"], int(xo.get("/Width", 0)), int(xo.get("/Height", 0)))
                elif sub == "/Form":
                    self.forms_seen += 1
                    m = xo.get("/Matrix")
                    fm = tuple(float(v) for v in m) if m is not None else (1, 0, 0, 1, 0, 0)
                    res = xo.get("/Resources")
                    try:
                        res = res.get_object() if res is not None else resources
                    except Exception:
                        res = resources
                    self.run(xo, res, mul(fm, state["ctm"]), depth + 1)
            elif op == "INLINE IMAGE":
                try:
                    settings = operands.get("settings", {}) if isinstance(operands, dict) else {}
                    w = int(settings.get("/W", settings.get("/Width", 0)))
                    h = int(settings.get("/H", settings.get("/Height", 0)))
                except Exception:
                    w = h = 0
                self.add_image(state["ctm"], w, h)

    def add_image(self, ctm, pw, ph):
        corners = [apply(ctm, 0, 0), apply(ctm, 1, 0), apply(ctm, 1, 1), apply(ctm, 0, 1)]
        xs = [c[0] for c in corners]
        ys = [c[1] for c in corners]
        self.images.append({"bbox": [min(xs), min(ys), max(xs), max(ys)], "px": [pw, ph]})


def is_white(color):
    if len(color) == 1:
        return color[0] >= 0.98
    if len(color) == 3:
        return min(color) >= 0.98
    if len(color) == 4:
        return max(color) <= 0.02
    return False


def width(b):
    return b[2] - b[0]


def height(b):
    return b[3] - b[1]


def touch(a, b, margin):
    return not (a[2] + margin < b[0] or b[2] + margin < a[0] or a[3] + margin < b[1] or b[3] + margin < a[1])


def distinct(values, tol=1.0):
    out = []
    for v in sorted(values):
        if not out or v - out[-1] > tol:
            out.append(v)
    return len(out)


def bars(boxes):
    """At least three boxes sharing a bottom (or a left edge) with at least three different heights (or widths)."""
    best = 0
    for key, length, other in ((1, height, width), (0, width, height)):
        groups = {}
        for b in boxes:
            groups.setdefault(round(b[key]), []).append(b)
        for edge, members in groups.items():
            near = [b for e, ms in groups.items() if abs(e - edge) <= 1 for b in ms]
            if len(near) >= 3 and distinct([length(b) for b in near]) >= 3:
                best = max(best, len(near))
    return best


def clusters(paths, page_box):
    pw, ph = width(page_box), height(page_box)
    items = [p for p in paths if (p["fill"] or p["stroke"]) and not (width(p["bbox"]) >= 0.9 * pw and height(p["bbox"]) >= 0.9 * ph)]
    parent = list(range(len(items)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    # Sweep by x to keep this near-linear on busy pages.
    order = sorted(range(len(items)), key=lambda i: items[i]["bbox"][0])
    active = []
    for i in order:
        b = items[i]["bbox"]
        active = [j for j in active if items[j]["bbox"][2] + MARGIN >= b[0]]
        for j in active:
            if touch(b, items[j]["bbox"], MARGIN):
                parent[find(i)] = find(j)
        active.append(i)
    groups = {}
    for i in range(len(items)):
        groups.setdefault(find(i), []).append(items[i])
    return list(groups.values())


def chart_of(members):
    xs0 = min(p["bbox"][0] for p in members)
    ys0 = min(p["bbox"][1] for p in members)
    xs1 = max(p["bbox"][2] for p in members)
    ys1 = max(p["bbox"][3] for p in members)
    box = [xs0, ys0, xs1, ys1]
    if width(box) < MIN_W or height(box) < MIN_H or len(members) < 3:
        return None
    # Rounded bars (an SVG rect with rx) are boxes with a few corner curves (Chromium writes 16).
    filled_boxes = [p["bbox"] for p in members if p["fill"] and p["diag"] == 0 and p["curves"] <= 16 and p["subpaths"] == 1 and width(p["bbox"]) >= 1 and height(p["bbox"]) >= 1]
    n_bars = bars(filled_boxes)
    curved = [p["bbox"] for p in members if p["fill"] and p["curves"] > 0 and width(p["bbox"]) >= 4 and height(p["bbox"]) >= 4]
    overlapping = sum(1 for i, a in enumerate(curved) if any(i != j and touch(a, b, -0.5) for j, b in enumerate(curved)))
    diagonal = sum(p["diag"] for p in members if p["stroke"] or (p["fill"] and not p["boxy"]))
    kinds = []
    if n_bars >= 3:
        kinds.append("bars")
    if overlapping >= 3:
        kinds.append("pie")
    if diagonal >= 3:
        kinds.append("lines")
    if not kinds:
        return None
    return {"bbox": [round(v, 1) for v in box], "kinds": kinds, "paths": len(members), "bars": n_bars, "curvedFills": overlapping, "diagonalSegments": diagonal}


def main(path):
    out = {"ok": False, "pages": [], "error": None}
    try:
        reader = PdfReader(path)
        n = len(reader.pages)
    except Exception as e:  # noqa: BLE001
        out["error"] = f"pypdf could not open it: {e}"
        print(json.dumps(out))
        return
    out["ok"] = True
    out["pageCount"] = n
    out["encrypted"] = bool(reader.is_encrypted)
    for i, page in enumerate(reader.pages[:60]):
        box = [float(v) for v in page.mediabox]
        info = {"page": i + 1, "width": round(width(box), 1), "height": round(height(box), 1), "charts": [], "images": [], "textChars": 0, "error": None}
        try:
            info["textChars"] = len((page.extract_text() or "").strip())
        except Exception as e:  # noqa: BLE001
            info["error"] = f"text: {e}"
        try:
            c = Collector(reader)
            contents = page.get_contents()
            resources = page.get("/Resources")
            resources = resources.get_object() if resources is not None else {}
            if contents is not None:
                c.run(contents, resources, (1, 0, 0, 1, 0, 0))
            info["paths"] = len(c.paths)
            for img in c.images:
                b = img["bbox"]
                big = width(b) >= MIN_W and height(b) >= MIN_H and img["px"][0] >= MIN_PX_W and img["px"][1] >= MIN_PX_H
                info["images"].append({"bbox": [round(v, 1) for v in b], "px": img["px"], "chartSized": big})
            charts = []
            for members in clusters(c.paths, box):
                chart = chart_of(members)
                if chart:
                    chart["source"] = "vector"
                    charts.append(chart)
            for img in info["images"]:
                if img["chartSized"] and not any(touch(img["bbox"], ch["bbox"], -0.5) for ch in charts):
                    charts.append({"bbox": img["bbox"], "kinds": ["raster"], "source": "raster", "px": img["px"]})
            info["charts"] = charts
        except Exception as e:  # noqa: BLE001
            info["error"] = f"content: {e}"
        out["pages"].append(info)
    print(json.dumps(out))


if __name__ == "__main__":
    main(sys.argv[1])
