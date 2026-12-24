"""PDFs from different producers, for the chart detector's tests.

Usage: python3 -I make_pdfs.py <out dir>

Writes:
  reportlab-vector.pdf   reportlab graphics: a bar chart, a line chart, a pie (3 charts)
  reportlab-raster.pdf   reportlab with two PNG charts drawn with Pillow (2 charts)
  reportlab-table.pdf    reportlab text with a zebra-striped table, a coloured header row and rules (0 charts)
  matplotlib.pdf         matplotlib PNG and SVG-free figure embedded by reportlab (2 charts), only when matplotlib imports
Prints the names it wrote, one per line.
"""
import io
import os
import sys

from reportlab.graphics.charts.barcharts import VerticalBarChart
from reportlab.graphics.charts.linecharts import HorizontalLineChart
from reportlab.graphics.charts.piecharts import Pie
from reportlab.graphics.shapes import Drawing
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import cm
from reportlab.platypus import Image, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

STYLES = getSampleStyleSheet()
TEXT = "Fictional figures for a test of the chart detector. " * 12


def bar_chart():
    d = Drawing(400, 200)
    c = VerticalBarChart()
    c.x, c.y, c.width, c.height = 40, 30, 330, 150
    c.data = [[12, 30, 22, 41, 18]]
    c.categoryAxis.categoryNames = ["A", "B", "C", "D", "E"]
    c.bars[0].fillColor = colors.HexColor("#3366aa")
    d.add(c)
    return d


def line_chart():
    d = Drawing(400, 200)
    c = HorizontalLineChart()
    c.x, c.y, c.width, c.height = 40, 30, 330, 150
    c.data = [[3, 9, 4, 12, 7, 15], [5, 6, 8, 7, 11, 10]]
    c.categoryAxis.categoryNames = ["J", "F", "M", "A", "M", "J"]
    d.add(c)
    return d


def pie_chart():
    d = Drawing(300, 200)
    p = Pie()
    p.x, p.y, p.width, p.height = 80, 20, 160, 160
    p.data = [40, 25, 20, 15]
    p.labels = ["W", "X", "Y", "Z"]
    d.add(p)
    return d


def reportlab_vector(path):
    doc = SimpleDocTemplate(path, pagesize=A4)
    story = [Paragraph("Vector charts", STYLES["Title"]), Paragraph(TEXT, STYLES["Normal"]), bar_chart(), Spacer(1, 12), line_chart(), Paragraph(TEXT, STYLES["Normal"]), pie_chart()]
    doc.build(story)


def pil_chart(kind):
    from PIL import Image as PILImage, ImageDraw

    img = PILImage.new("RGB", (800, 450), "white")
    draw = ImageDraw.Draw(img)
    if kind == "bars":
        for i, v in enumerate([120, 300, 210, 380, 160]):
            draw.rectangle([80 + i * 130, 420 - v, 160 + i * 130, 420], fill=(51, 102, 170))
    else:
        pts = [(60 + i * 120, 400 - v) for i, v in enumerate([50, 180, 120, 300, 260, 350])]
        draw.line(pts, fill=(200, 60, 60), width=5)
    draw.line([(50, 420), (780, 420)], fill="black", width=2)
    buf = io.BytesIO()
    img.save(buf, "PNG")
    buf.seek(0)
    return buf


def reportlab_raster(path):
    doc = SimpleDocTemplate(path, pagesize=A4)
    story = [Paragraph("Raster charts", STYLES["Title"]), Paragraph(TEXT, STYLES["Normal"]),
             Image(pil_chart("bars"), width=14 * cm, height=7.9 * cm), Paragraph(TEXT, STYLES["Normal"]),
             Image(pil_chart("line"), width=14 * cm, height=7.9 * cm)]
    doc.build(story)


def reportlab_table(path):
    doc = SimpleDocTemplate(path, pagesize=A4)
    rows = [["Region", "Share", "Change", "Notes on the region"]] + [[f"R{i}", f"{10 + i}%", f"+{i}.0", "words " * (i % 4 + 1)] for i in range(14)]
    table = Table(rows, colWidths=[3 * cm, 2.5 * cm, 2.5 * cm, 8 * cm])
    style = [("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#223355")), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
             ("GRID", (0, 0), (-1, -1), 0.5, colors.grey), ("LINEBELOW", (0, 0), (-1, 0), 1.5, colors.black)]
    for r in range(1, len(rows)):
        if r % 2 == 0:
            style.append(("BACKGROUND", (0, r), (-1, r), colors.HexColor("#eef2f8")))
    table.setStyle(TableStyle(style))
    story = [Paragraph("A table, no charts", STYLES["Title"]), Paragraph(TEXT, STYLES["Normal"]), table, Paragraph(TEXT, STYLES["Normal"])]
    doc.build(story)


def matplotlib_pdf(path):
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    images = []
    for kind in ("bar", "line"):
        fig, ax = plt.subplots(figsize=(6, 3.2), dpi=120)
        if kind == "bar":
            ax.bar(["A", "B", "C", "D"], [12, 30, 22, 41])
        else:
            ax.plot([1, 2, 3, 4, 5], [3, 9, 4, 12, 7])
        buf = io.BytesIO()
        fig.savefig(buf, format="png")
        plt.close(fig)
        buf.seek(0)
        images.append(buf)
    doc = SimpleDocTemplate(path, pagesize=A4)
    story = [Paragraph("matplotlib charts", STYLES["Title"]), Paragraph(TEXT, STYLES["Normal"])]
    for buf in images:
        story += [Image(buf, width=14 * cm, height=7.5 * cm), Spacer(1, 12)]
    doc.build(story)


def main(out):
    os.makedirs(out, exist_ok=True)
    for name, fn in (("reportlab-vector.pdf", reportlab_vector), ("reportlab-raster.pdf", reportlab_raster), ("reportlab-table.pdf", reportlab_table)):
        fn(os.path.join(out, name))
        print(name)
    try:
        import matplotlib  # noqa: F401
    except ImportError:
        return
    matplotlib_pdf(os.path.join(out, "matplotlib.pdf"))
    print("matplotlib.pdf")


if __name__ == "__main__":
    main(sys.argv[1])
