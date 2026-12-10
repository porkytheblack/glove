"""The studio-report reference solver's build script (offline tests only).

It writes a report on the fictional Nimbus Exchange sources with reportlab:
an executive summary, a part on 2026, a part with predictions for 2027, a
note on sources and method, and vector charts drawn from the source's
figures. Flags make the wrong solutions: --no-predictions leaves the
predictions part out, --charts N draws N charts.

Usage: python3 make_report.py <out.pdf> [--no-predictions] [--charts N]
"""
import os
import sys

from reportlab.graphics.charts.barcharts import HorizontalBarChart, VerticalBarChart
from reportlab.graphics.charts.linecharts import HorizontalLineChart
from reportlab.graphics.shapes import Drawing, String
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

STYLES = getSampleStyleSheet()
H1, H2, BODY = STYLES["Heading1"], STYLES["Heading2"], STYLES["BodyText"]
INK = colors.HexColor("#1f4e79")


def quarters_chart():
    d = Drawing(440, 210)
    c = VerticalBarChart()
    c.x, c.y, c.width, c.height = 50, 35, 360, 150
    c.data = [[61, 88, 117, 146]]
    c.categoryAxis.categoryNames = ["Q1 2026", "Q2 2026", "Q3 2026", "Q4 2026"]
    c.valueAxis.valueMin = 0
    c.bars[0].fillColor = INK
    d.add(c)
    d.add(String(50, 195, "Tokens routed per quarter, 2026 (trillions)", fontSize=9))
    return d


def tasks_chart():
    d = Drawing(440, 170)
    c = HorizontalBarChart()
    c.x, c.y, c.width, c.height = 90, 20, 320, 120
    c.data = [[38, 12, 4.5]]
    c.categoryAxis.categoryNames = ["Coding", "Role-play", "Translation"]
    c.valueAxis.valueMin = 0
    c.bars[0].fillColor = colors.HexColor("#c0504d")
    d.add(c)
    d.add(String(90, 155, "Share of tokens by task, 2026 (%)", fontSize=9))
    return d


def shares_chart():
    d = Drawing(440, 190)
    c = HorizontalBarChart()
    c.x, c.y, c.width, c.height = 150, 20, 260, 140
    c.data = [[64, 47, 38, 18]]
    c.categoryAxis.categoryNames = ["Agentic tokens", "Open-weight tokens", "Coding tokens", "Open-weight spend"]
    c.valueAxis.valueMin = 0
    c.valueAxis.valueMax = 100
    c.bars[0].fillColor = colors.HexColor("#9bbb59")
    d.add(c)
    d.add(String(150, 175, "Four shares from 2026 (%)", fontSize=9))
    return d


SUMMARY = [
    "Nimbus Exchange routed 412T tokens in 2026, 3.1x the volume of 2025, and by December requests had reached 1.8B per day. "
    "The growth came mostly from agents: agentic traffic took 64% of all tokens, up from 22% a year earlier.",
    "Prices fell as volume rose. The median price per million tokens went from $0.90 in January to $0.35 in December, "
    "and caching did much of the work: the cache hit rate on agentic prompts reached 81.5% in the fourth quarter.",
    "Open-weight models served 47% of tokens but only 18% of spend, which says they win on volume and lose on value. "
    "Coding is the largest single task at 38% of tokens.",
]

YEAR = [
    ("Volume", "The year's headline is scale. Nimbus routed 412T tokens across 2026, and the quarterly series climbs every quarter: 61T in the first quarter, 88T in the second, 117T in the third and 146T in the fourth. "
     "That is 3.1x the volume of 2025, and the daily request count reached 1.8B in December 2026. The growth was not a single spike; each quarter added more than the one before, which matters for anything we say about 2027."),
    ("Agents", "Agentic traffic is the reason for most of that growth. In 2026 agents took 64% of all tokens, against 22% a year earlier. "
     "Agentic prompts are long: the average one carried 9.2K tokens of context, because an agent sends its working state again on every turn. "
     "That is also why caching matters so much more for agents than for people typing into a chat box."),
    ("Caching and price", "The cache hit rate on agentic prompts reached 81.5% in the fourth quarter of 2026. A request whose prefix is cached costs a fraction of one that is not, "
     "and the median price per million tokens fell from $0.90 in January 2026 to $0.35 in December 2026. Some of that fall is list prices; some is the mix of models; some is caching. "
     "The source does not split the fall between those causes, so this report does not either."),
    ("Open weights", "Open-weight models served 47% of tokens but only 18% of spend. They are cheap enough to win volume, and the closed models still take most of the money. "
     "The gap between the two shares is the clearest sign in the data that price, not capability alone, decides where tokens go."),
    ("Tasks", "By task, coding took 38% of tokens, role-play 12% and translation 4.5%. Coding is both the largest task and the one most often run by agents, "
     "so the two trends above are partly one trend seen twice."),
]

PREDICTIONS = [
    ("Prediction 1: agents pass three quarters of tokens", "Prediction: agentic traffic will take more than three quarters of tokens in 2027. "
     "The argument is the trend in the data: the agentic share went from 22% to 64% in one year while total volume grew 3.1x. Even a much slower rise would cross that line."),
    ("Prediction 2: the price keeps falling, more slowly", "Prediction: the median price per million tokens will fall again in 2027, but by less than the fall from $0.90 to $0.35 seen in 2026. "
     "Caching already covers 81.5% of agentic prompts, so the cheapest lever has been mostly pulled."),
    ("Prediction 3: open weights gain spend, not only tokens", "Prediction: the open-weight share of spend will rise from 18% while their share of tokens stays near 47%. "
     "This is the most uncertain of the three: it depends on open models closing the quality gap on coding, which took 38% of tokens."),
]

FILLER_2026 = ("This part describes 2026 as the source reports it. Its figures are quoted as the source gives them, with the year they belong to, "
               "and where the source gives no figure for something the text says so instead of estimating one.")

FILLER = ("Each statement in this part is argued from a figure in the source, and each is labelled as a prediction because it is one: the data describes 2026, not 2027. "
          "Where the source is silent we say so rather than guess, and none of the numbers in this report were computed from other numbers.")


def build(out, predictions=True, charts=3):
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    doc = SimpleDocTemplate(out, pagesize=A4, title="State of AI 2026", author="lether-bench reference")
    story = [Paragraph("The State of Imaginary Inference: 2026, and what to expect in 2027", STYLES["Title"]), Spacer(1, 12)]
    story += [Paragraph("Executive summary", H1)] + [Paragraph(text, BODY) for text in SUMMARY]
    story.append(PageBreak())
    story.append(Paragraph("The state of AI in 2026", H1))
    drawn = 0
    makers = [quarters_chart, tasks_chart, shares_chart]
    for i, (title, text) in enumerate(YEAR):
        story += [Paragraph(title, H2), Paragraph(text, BODY), Paragraph(text, BODY), Paragraph(FILLER_2026, BODY)]
        if drawn < charts and i in (0, 1, 4):
            story += [Spacer(1, 8), makers[drawn](), Spacer(1, 8)]
            drawn += 1
    if predictions:
        story.append(PageBreak())
        story.append(Paragraph("Predictions for 2027", H1))
        story.append(Paragraph(FILLER, BODY))
        for title, text in PREDICTIONS:
            story += [Paragraph(title, H2), Paragraph(text, BODY), Paragraph(FILLER, BODY)]
    else:
        # The same length without the predictions part, so that part is the only thing missing.
        story.append(Paragraph("More on 2026", H1))
        story += [Paragraph(text, BODY) for _, text in YEAR]
    story.append(PageBreak())
    story.append(Paragraph("Sources and method", H1))
    story.append(Paragraph("Every figure comes from the fictional Nimbus Exchange document in sources/. Charts are drawn from its quarterly table and task shares. "
                           "The predictions are reasoning from those figures, not data.", BODY))
    doc.build(story)


if __name__ == "__main__":
    args = sys.argv[1:]
    n = 3
    if "--charts" in args:
        n = int(args[args.index("--charts") + 1])
    build(args[0], predictions="--no-predictions" not in args, charts=n)
