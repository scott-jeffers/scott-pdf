"""Draw the ScottPDF demo plan set: a fictional urban corner site.

Sheets (36 x 24 in, ARCH D):
  C-100 Site plan            1" = 10'
  C-200 Grading & drainage   1" = 10'
  A-101 Roof plan            1/8" = 1'-0"

plus a one-sheet city block (C-101, 1" = 20').

Everything is vector line work and real text, so snapping, search,
text editing and measuring all have something to work with. The site and
company are fictional.

Rebuild (needs reportlab; run from the repo root):
  python3 scripts/demo/site_plans.py /tmp/set.pdf /tmp/block.pdf
  node scripts/demo/scale.mjs /tmp/set.pdf public/demo/market-4th-site-plans.pdf "10|1\" = 10'" "10|1\" = 10'" "8|1/8\" = 1'-0\""
  node scripts/demo/scale.mjs /tmp/block.pdf public/demo/riverton-yards-block.pdf "20|1\" = 20'"
"""
import math
import sys

from reportlab.lib.colors import Color, black, white
from reportlab.pdfgen import canvas

IN = 72.0
W, H = 36 * IN, 24 * IN
INK = Color(0.08, 0.08, 0.08)
GREY = Color(0.62, 0.62, 0.62)
LIGHT = Color(0.80, 0.80, 0.80)
BLUE = Color(0.10, 0.30, 0.62)
GREEN = Color(0.20, 0.45, 0.25)

PROJECT = "MARKET & 4TH MIXED-USE"
ADDRESS = "400 MARKET STREET, RIVERTON"


class Sheet:
    """A plan view: feet to points with origin at the lot's SW corner."""

    def __init__(self, c, ox, oy, pt_per_ft):
        self.c, self.ox, self.oy, self.k = c, ox, oy, pt_per_ft

    def p(self, x, y):
        return self.ox + x * self.k, self.oy + y * self.k

    def poly(self, pts, close=True, fill=None, stroke=True):
        path = self.c.beginPath()
        x, y = self.p(*pts[0])
        path.moveTo(x, y)
        for q in pts[1:]:
            path.lineTo(*self.p(*q))
        if close:
            path.close()
        if fill is not None:
            self.c.setFillColor(fill)
        self.c.drawPath(path, stroke=1 if stroke else 0, fill=1 if fill is not None else 0)

    def line(self, a, b):
        self.c.line(*self.p(*a), *self.p(*b))

    def rect(self, x, y, w, h, fill=None, stroke=True):
        self.poly([(x, y), (x + w, y), (x + w, y + h), (x, y + h)], fill=fill, stroke=stroke)

    def circle(self, x, y, r_ft=None, r_pt=None, fill=False):
        r = r_pt if r_pt is not None else r_ft * self.k
        self.c.circle(*self.p(x, y), r, stroke=1, fill=1 if fill else 0)

    def text(self, x, y, s, size=8, font="Helvetica", anchor="left", angle=0, color=INK):
        c = self.c
        c.saveState()
        c.setFillColor(color)
        c.setFont(font, size)
        c.translate(*self.p(x, y))
        if angle:
            c.rotate(angle)
        lines = s.split("\n")
        for i, ln in enumerate(lines):
            yy = -i * size * 1.2
            if anchor == "center":
                c.drawCentredString(0, yy, ln)
            elif anchor == "right":
                c.drawRightString(0, yy, ln)
            else:
                c.drawString(0, yy, ln)
        c.restoreState()

    def hatch(self, x, y, w, h, step_ft, color=LIGHT, width=0.35):
        """45-degree hatch clipped to a rectangle."""
        c = self.c
        c.saveState()
        path = c.beginPath()
        path.rect(*self.p(x, y), w * self.k, h * self.k)
        c.clipPath(path, stroke=0, fill=0)
        c.setStrokeColor(color)
        c.setLineWidth(width)
        n = int((w + h) / step_ft) + 2
        for i in range(n):
            d = i * step_ft
            self.line((x + d, y), (x + d - h, y + h))
        c.restoreState()

    def dim(self, a, b, off, label, size=7):
        """Dimension line between a and b, offset off feet to the left of a->b."""
        c = self.c
        ax, ay = a
        bx, by = b
        L = math.hypot(bx - ax, by - ay)
        ux, uy = (bx - ax) / L, (by - ay) / L
        nx, ny = -uy, ux
        a2 = (ax + nx * off, ay + ny * off)
        b2 = (bx + nx * off, by + ny * off)
        c.saveState()
        c.setStrokeColor(INK)
        c.setLineWidth(0.4)
        ext = 1.5 if off > 0 else -1.5
        self.line((ax + nx * 1.0 * (1 if off > 0 else -1), ay + ny * 1.0 * (1 if off > 0 else -1)), (a2[0] + nx * ext * 0.5, a2[1] + ny * ext * 0.5))
        self.line((bx + nx * 1.0 * (1 if off > 0 else -1), by + ny * 1.0 * (1 if off > 0 else -1)), (b2[0] + nx * ext * 0.5, b2[1] + ny * ext * 0.5))
        self.line(a2, b2)
        # tick marks, as civil drawings use
        t = 0.9
        for q in (a2, b2):
            self.line((q[0] - (ux + nx) * t, q[1] - (uy + ny) * t), (q[0] + (ux + nx) * t, q[1] + (uy + ny) * t))
        ang = math.degrees(math.atan2(uy, ux))
        if ang > 90 or ang <= -90:
            ang += 180
        mx, my = (a2[0] + b2[0]) / 2, (a2[1] + b2[1]) / 2
        gap = 0.8
        self.text(mx + nx * gap * (1 if off > 0 else -1) * 0 , my + ny * gap, label, size=size, anchor="center", angle=ang)
        c.restoreState()

    def leader(self, tip, at, label, size=7, color=INK):
        c = self.c
        c.saveState()
        c.setStrokeColor(color)
        c.setFillColor(color)
        c.setLineWidth(0.5)
        self.line(at, tip)
        # arrowhead
        tx, ty = self.p(*tip)
        fx, fy = self.p(*at)
        ang = math.atan2(fy - ty, fx - tx)
        s = 5
        path = c.beginPath()
        path.moveTo(tx, ty)
        path.lineTo(tx + s * math.cos(ang + 0.3), ty + s * math.sin(ang + 0.3))
        path.lineTo(tx + s * math.cos(ang - 0.3), ty + s * math.sin(ang - 0.3))
        path.close()
        c.drawPath(path, stroke=0, fill=1)
        right = at[0] >= tip[0]
        self.text(at[0] + (0.6 if right else -0.6), at[1] - 0.4, label, size=size, anchor="left" if right else "right", color=color)
        c.restoreState()


# ---------------------------------------------------------------- sheet furniture

def border_and_title(c, sheet_no, title, scale_label, idx, total, notes=None):
    c.setStrokeColor(INK)
    c.setLineWidth(2)
    c.rect(0.5 * IN, 0.5 * IN, W - 1.0 * IN, H - 1.0 * IN)
    tb_x = W - 0.5 * IN - 3.5 * IN
    c.line(tb_x, 0.5 * IN, tb_x, H - 0.5 * IN)
    c.setLineWidth(0.6)
    x0, x1 = tb_x + 0.15 * IN, W - 0.65 * IN
    y = H - 0.9 * IN

    def rule(yy):
        c.line(tb_x, yy, W - 0.5 * IN, yy)

    c.setFillColor(INK)
    c.setFont("Helvetica-Bold", 14)
    c.drawString(x0, y, "EXAMPLE CIVIL")
    c.drawString(x0, y - 17, "ENGINEERING")
    c.setFont("Helvetica", 7.5)
    c.drawString(x0, y - 32, "A fictional firm for the ScottPDF demo")
    c.drawString(x0, y - 42, "Riverton  ·  (555) 010-0100")
    rule(y - 54)

    y -= 76
    c.setFont("Helvetica", 7)
    c.drawString(x0, y + 8, "PROJECT")
    c.setFont("Helvetica-Bold", 12)
    c.drawString(x0, y - 8, PROJECT)
    c.setFont("Helvetica", 8.5)
    c.drawString(x0, y - 22, ADDRESS)
    c.drawString(x0, y - 34, "PARCEL 07-114-022  ·  ZONE MX-5")
    rule(y - 46)

    y -= 66
    c.setFont("Helvetica", 7)
    c.drawString(x0, y + 8, "OWNER")
    c.setFont("Helvetica", 8.5)
    c.drawString(x0, y - 6, "RIVERTON MARKET PARTNERS LLC (FICTIONAL)")
    rule(y - 18)

    # revisions
    y -= 36
    c.setFont("Helvetica", 7)
    c.drawString(x0, y + 8, "REVISIONS")
    c.setFont("Helvetica-Bold", 7)
    cols = [x0, x0 + 0.35 * IN, x0 + 1.05 * IN]
    for cx, h in zip(cols, ["NO.", "DATE", "DESCRIPTION"]):
        c.drawString(cx, y - 6, h)
    c.setFont("Helvetica", 7.5)
    revs = [("0", "10/06/26", "ISSUED FOR SITE PLAN REVIEW"), ("1", "11/17/26", "CITY COMMENTS, ROUND 1")]
    for i, r in enumerate(revs):
        for cx, s in zip(cols, r):
            c.drawString(cx, y - 18 - i * 11, s)
    for i in range(5):
        c.line(x0, y - 21 - i * 11, x1, y - 21 - i * 11)
    rule(y - 80)

    # notes block (sheet specific)
    y -= 98
    if notes:
        c.setFont("Helvetica-Bold", 8)
        c.drawString(x0, y + 6, notes[0])
        c.setFont("Helvetica", 7)
        yy = y - 8
        for n in notes[1:]:
            for ln in n.split("\n"):
                c.drawString(x0, yy, ln)
                yy -= 9
            yy -= 3

    # demo stamp
    sy = 6.4 * IN
    c.setStrokeColor(Color(0.75, 0.15, 0.12))
    c.setFillColor(Color(0.75, 0.15, 0.12))
    c.setLineWidth(1.2)
    c.rect(x0, sy, x1 - x0, 0.62 * IN)
    c.setFont("Helvetica-Bold", 11)
    c.drawCentredString((x0 + x1) / 2, sy + 0.36 * IN, "DEMO DRAWING")
    c.setFont("Helvetica", 7.5)
    c.drawCentredString((x0 + x1) / 2, sy + 0.14 * IN, "FICTIONAL SITE · NOT FOR CONSTRUCTION")
    c.setStrokeColor(INK)
    c.setFillColor(INK)
    c.setLineWidth(0.6)

    rule(5.9 * IN)
    c.setFont("Helvetica", 7)
    c.drawString(x0, 5.65 * IN, "DRAWN  JLM     CHECKED  SJ     DATE  11/17/26")
    c.drawString(x0, 5.45 * IN, "PROJECT NO.  26-114")
    c.drawString(x0, 5.25 * IN, "SCALE  " + scale_label)
    rule(5.1 * IN)
    c.setFont("Helvetica", 7)
    c.drawString(x0, 4.85 * IN, "SHEET TITLE")
    c.setFont("Helvetica-Bold", 15)
    lines = title.split("\n")
    for i, ln in enumerate(lines):
        c.drawString(x0, 4.55 * IN - i * 19, ln)
    rule(3.3 * IN)
    c.setFont("Helvetica", 7)
    c.drawString(x0, 3.05 * IN, "SHEET")
    c.setFont("Helvetica-Bold", 44)
    c.drawCentredString((x0 + x1) / 2, 1.85 * IN, sheet_no)
    c.setFont("Helvetica", 8)
    c.drawCentredString((x0 + x1) / 2, 1.2 * IN, f"{idx} OF {total}")


def north_arrow(c, x, y):
    c.saveState()
    c.setLineWidth(0.8)
    c.circle(x, y, 26)
    path = c.beginPath()
    path.moveTo(x, y + 34)
    path.lineTo(x - 9, y - 14)
    path.lineTo(x, y - 6)
    path.close()
    c.setFillColor(INK)
    c.drawPath(path, stroke=1, fill=1)
    path = c.beginPath()
    path.moveTo(x, y + 34)
    path.lineTo(x + 9, y - 14)
    path.lineTo(x, y - 6)
    path.close()
    c.setFillColor(white)
    c.drawPath(path, stroke=1, fill=1)
    c.setFillColor(INK)
    c.setFont("Helvetica-Bold", 14)
    c.drawCentredString(x, y + 40, "N")
    c.restoreState()


def scale_bar(c, x, y, pt_per_ft, step_ft, n, label, unit="FT"):
    c.saveState()
    c.setLineWidth(0.6)
    seg = step_ft * pt_per_ft
    for i in range(n):
        c.setFillColor(INK if i % 2 == 0 else white)
        c.rect(x + i * seg, y, seg, 6, stroke=1, fill=1)
    c.setFillColor(INK)
    c.setFont("Helvetica", 7)
    for i in range(n + 1):
        c.drawCentredString(x + i * seg, y + 10, str(i * step_ft))
    c.drawString(x + n * seg + 8, y, unit)
    c.setFont("Helvetica-Bold", 9)
    c.drawString(x, y - 14, "GRAPHIC SCALE   " + label)
    c.restoreState()


def drawing_title(c, x, y, num, title, scale):
    c.saveState()
    c.setLineWidth(1)
    c.circle(x, y, 16)
    c.line(x - 16, y, x + 16, y)
    c.setFont("Helvetica-Bold", 11)
    c.drawCentredString(x, y + 3, num)
    c.setFont("Helvetica", 7)
    c.drawCentredString(x, y - 10, "C-1" if num else "")
    c.setFont("Helvetica-Bold", 14)
    c.drawString(x + 26, y + 2, title)
    c.setLineWidth(1.4)
    c.line(x + 26, y - 4, x + 26 + 7.6 * len(title), y - 4)
    c.setFont("Helvetica", 9)
    c.drawString(x + 26, y - 17, "SCALE: " + scale)
    c.restoreState()


# ---------------------------------------------------------------- shared base plan

LOT_W, LOT_D = 200.0, 150.0
# building footprint, lot coordinates (ft); plaza cut-out at the SE corner
BLDG = [(0, 0), (172, 0), (172, 22), (200, 22), (200, 118), (0, 118)]


def base_plan(s, screened=False):
    c = s.c
    ink = GREY if screened else INK
    soft = LIGHT if screened else GREY
    c.setStrokeColor(ink)
    c.setFillColor(ink)

    # --- streets (curbs, centerlines, sidewalks)
    c.setLineWidth(0.9)
    # Market St (south): sidewalk 0..-14, curb at -14, centerline at -44
    s.line((-24, -14), (214, -14))
    s.line((-24, -14.5), (214 - 0.5, -14.5))
    # 4th St (east): sidewalk 200..214, curb at x=214, centerline at x=244
    s.line((214, -14), (214, 178))
    s.line((214.5, -14.5), (214.5, 178))
    # curb return radius at the SE corner (drawn as a short arc)
    c.saveState()
    c.setLineWidth(0.9)
    cx, cy = s.p(229, -29)
    r = 15 * s.k
    c.arc(cx - r, cy - r, cx + r, cy + r, 90, 90)
    c.restoreState()
    # alley (north) 20 ft wide concrete, y 150..170
    s.line((-24, 150), (214, 150))
    s.line((-24, 170), (214, 170))
    for x in range(-24, 214, 15):
        c.setLineWidth(0.25)
        s.line((x, 150), (x, 170))
    s.line((-24, 160), (214, 160))

    # centerlines
    c.saveState()
    c.setDash([18, 4, 3, 4])
    c.setLineWidth(0.6)
    s.line((-24, -44), (214, -44))
    s.line((244, -40), (244, 178))
    c.restoreState()
    # lane striping (Market St parking lane)
    c.saveState()
    c.setLineWidth(0.4)
    c.setDash([10, 10])
    s.line((-24, -22), (200, -22))
    s.line((222, 0), (222, 178))
    c.restoreState()
    # crosswalks (ladder) at the corner
    c.setLineWidth(0.5)
    for i in range(10):
        s.rect(218 + i * 2.6, -24, 1.3, 10, stroke=True)
    for i in range(12):
        s.rect(202, -43 + i * 2.4, 10, 1.2, stroke=True)
    # curb ramps
    s.poly([(205, -14), (211, -14), (214, -11), (214, -5)], close=False)

    # sidewalk scoring and tree wells along Market St
    c.setLineWidth(0.25)
    for x in range(-24, 214, 5):
        s.line((x, -14), (x, 0))
    c.setLineWidth(0.6)
    for x in (12, 42, 72, 102, 132, 162):
        s.rect(x - 2.5, -11.5, 5, 5)
        s.circle(x, -9, 9, fill=False)
    for y in (40, 70, 100, 130):
        s.rect(204.5, y - 2.5, 5, 5)
        s.circle(207, y, 9, fill=False)

    # neighbours to the west
    c.setLineWidth(0.8)
    s.rect(-24, 4, 22, 110)
    s.hatch(-24, 4, 22, 110, 4, color=soft)
    s.text(-13, 62, "EXISTING\n4-STORY\nBUILDING\n(NOT A PART)", size=6.5, anchor="center", color=ink)

    # --- property line (heavy dash-dot)
    c.saveState()
    c.setLineWidth(1.8)
    c.setDash([24, 5, 4, 5])
    s.poly([(0, 0), (LOT_W, 0), (LOT_W, LOT_D), (0, LOT_D)])
    c.restoreState()

    # --- building
    c.setLineWidth(2.2)
    s.poly(BLDG, fill=Color(0.93, 0.93, 0.93) if not screened else Color(0.96, 0.96, 0.96))
    c.setFillColor(ink)
    # entries
    c.setLineWidth(0.8)
    for x in (40, 110):
        s.poly([(x - 4, 0), (x - 4, 2), (x + 4, 2), (x + 4, 0)], close=False)
    s.poly([(172, 8), (174, 8), (174, 16), (172, 16)], close=False)

    # --- north strip: loading, parking, planter, transformer
    c.setLineWidth(0.9)
    # driveway apron to the alley
    s.line((8, 118), (8, 150))
    s.line((38, 118), (38, 150))
    # loading berth
    c.setLineWidth(0.5)
    s.rect(10, 120, 12, 28)
    s.text(16, 134, "LOADING\n12'x30'", size=6, anchor="center", angle=90, color=ink)
    # parking stalls, 9' x 18' off the alley
    for i in range(9):
        x = 46 + i * 9
        s.line((x, 132), (x, 150))
    s.line((46 + 9 * 9, 132), (46 + 9 * 9, 150))
    s.line((46, 132), (46 + 81, 132))
    # accessible stall symbol (simple)
    s.rect(46.5, 134, 8, 5)
    s.text(50.5, 135.2, "VAN", size=5.5, anchor="center", color=ink)
    # transformer pad
    c.setLineWidth(0.8)
    s.rect(132, 122, 10, 8)
    s.text(137, 125, "XFMR", size=6, anchor="center", color=ink)
    # bioretention planter
    c.setLineWidth(1.0)
    s.rect(150, 122, 44, 24)
    c.setStrokeColor(GREEN if not screened else soft)
    s.hatch(150, 122, 44, 24, 3, color=GREEN if not screened else soft, width=0.3)
    c.setStrokeColor(ink)
    # trash enclosure
    s.rect(132, 136, 8, 12)
    s.text(136, 140, "TRASH", size=5.5, anchor="center", angle=90, color=ink)

    # --- corner plaza paving
    c.setLineWidth(0.25)
    for x in range(174, 200, 4):
        s.line((x, 0), (x, 22))
    for y in range(0, 22, 4):
        s.line((172, y), (200, y))

    # street names
    s.text(100, -36, "MARKET STREET", size=14, font="Helvetica-Bold", anchor="center", color=ink)
    s.text(100, -40, "(80' PUBLIC RIGHT-OF-WAY)", size=7, anchor="center", color=ink)
    s.text(232, 95, "4TH STREET", size=14, font="Helvetica-Bold", anchor="center", angle=90, color=ink)
    s.text(237, 95, "(60' PUBLIC RIGHT-OF-WAY)", size=7, anchor="center", angle=90, color=ink)
    s.text(100, 162.5, "PUBLIC ALLEY (20' R.O.W.)", size=8, font="Helvetica-Bold", anchor="center", color=ink)


RIGHT_X = 28.0 * IN       # right-hand column for tables and notes
RIGHT_W = 3.75 * IN


def table(c, x, y, rows, bold=()):
    """Two-column table; first row is the heading. Returns the y below it."""
    c.setStrokeColor(INK)
    c.setFillColor(INK)
    c.setLineWidth(0.6)
    h = len(rows) * 13 + 6
    c.rect(x, y - h + 10, RIGHT_W, h)
    for i, (a, b) in enumerate(rows):
        strong = i == 0 or a in bold
        c.setFont("Helvetica-Bold" if strong else "Helvetica", 8 if i == 0 else 7.5)
        c.drawString(x + 6, y - i * 13, a)
        c.drawRightString(x + RIGHT_W - 6, y - i * 13, b)
        if i:
            c.setLineWidth(0.25)
            c.line(x, y - i * 13 + 9.5, x + RIGHT_W, y - i * 13 + 9.5)
    return y - h - 14


def keynote_list(c, x, y, notes):
    c.setFillColor(INK)
    c.setStrokeColor(INK)
    c.setFont("Helvetica-Bold", 8)
    c.drawString(x, y, "KEYNOTES")
    y -= 16
    for n, txt in notes:
        c.setLineWidth(0.7)
        c.circle(x + 7, y + 2.5, 7)
        c.setFont("Helvetica-Bold", 7.5)
        c.drawCentredString(x + 7, y, str(n))
        c.setFont("Helvetica", 7.2)
        for j, ln in enumerate(txt.split("\n")):
            c.drawString(x + 20, y - j * 9, ln)
        y -= 9 * len(txt.split("\n")) + 8
    return y - 8


def tag(s, tip, at, n, color=INK):
    """Keynote: a leader from tip to a numbered circle at `at`."""
    c = s.c
    c.saveState()
    c.setStrokeColor(color)
    c.setFillColor(color)
    c.setLineWidth(0.5)
    ax, ay = s.p(*at)
    tx, ty = s.p(*tip)
    d = math.hypot(tx - ax, ty - ay)
    ex, ey = ax + (tx - ax) * 8 / d, ay + (ty - ay) * 8 / d
    c.line(ex, ey, tx, ty)
    c.circle(tx, ty, 1.6, stroke=0, fill=1)
    c.setFillColor(white)
    c.setLineWidth(0.8)
    c.circle(ax, ay, 8, stroke=1, fill=1)
    c.setFillColor(color)
    c.setFont("Helvetica-Bold", 8)
    c.drawCentredString(ax, ay - 2.8, str(n))
    c.restoreState()


def site_plan_sheet(c):
    k = 7.2  # 1" = 10'
    s = Sheet(c, 3.0 * IN, 5.2 * IN, k)
    base_plan(s)
    c.setStrokeColor(INK)
    c.setFillColor(INK)

    # bearings and distances on the property lines
    s.text(100, 2.2, "N 89°58'12\" E   200.00'", size=7, anchor="center")
    s.text(100, 147.5, "S 89°58'12\" W   200.00'", size=7, anchor="center")
    s.text(-1.0, 134, "N 00°01'48\" W   150.00'", size=7, anchor="center", angle=90)
    s.text(201.0, 75, "S 00°01'48\" E   150.00'", size=7, anchor="center", angle=-90)

    # building label
    s.text(86, 66, "PROPOSED 6-STORY MIXED-USE BUILDING", size=12, font="Helvetica-Bold", anchor="center")
    s.text(86, 61, "GROUND FLOOR RETAIL · 5 FLOORS RESIDENTIAL ABOVE", size=8, anchor="center")
    s.text(86, 57, "FOOTPRINT / ROOF AREA = 22,984 SF", size=8, anchor="center")
    s.text(86, 53, "FF = 101.50", size=8, anchor="center")

    # dimensions
    s.dim((0, 0), (0, 118), 8, "118.0'")
    s.dim((0, 118), (200, 118), -4, "200.0'")
    s.dim((172, 0), (200, 0), 6, "28.0'")
    s.dim((200, 0), (200, 22), 6, "22.0'")
    s.dim((46, 132), (127, 132), -3, "9 STALLS @ 9.0' = 81.0'")
    s.dim((46, 132), (46, 150), 3, "18.0'")
    s.dim((150, 122), (194, 122), -2.5, "44.0'")
    s.dim((194, 122), (194, 146), -3, "24.0'")
    s.text(-22, -8, "14' WALK", size=6.5)

    # keynote tags
    tag(s, (30, 140), (32, 125), 1)
    tag(s, (172, 140), (172, 154.5), 2)
    tag(s, (137, 127), (122, 124), 3)
    tag(s, (186, 11), (186, 30), 4)
    tag(s, (42, -9), (52, -26), 5)
    tag(s, (212, -9), (220, -32), 6)
    tag(s, (50.5, 136.5), (64, 124), 7)
    tag(s, (40, 1), (40, 12), 8)
    tag(s, (136, 142), (144, 154.5), 9)

    north_arrow(c, 30.0 * IN, 21.6 * IN)
    y = 19.9 * IN
    y = table(c, RIGHT_X, y, [
        ("SITE DATA", ""),
        ("LOT AREA", "30,000 SF (0.689 AC)"),
        ("BUILDING FOOTPRINT", "22,984 SF (76.6%)"),
        ("DRIVES, LOADING, PARKING", "4,600 SF"),
        ("CORNER PLAZA", "616 SF"),
        ("BIORETENTION PLANTER", "1,056 SF"),
        ("LANDSCAPE (OTHER)", "744 SF"),
        ("IMPERVIOUS TOTAL", "28,200 SF (94.0%)"),
        ("PARKING PROVIDED", "9 STALLS (1 VAN ACC.)"),
        ("ZONING", "MX-5, NO SETBACK REQ."),
    ], bold=("IMPERVIOUS TOTAL",))
    y = keynote_list(c, RIGHT_X, y, [
        (1, "24' DRIVEWAY APRON PER CITY STD. 3-12"),
        (2, "BIORETENTION PLANTER, 1,056 SF.\nTREATS ROOF RUNOFF, SEE C-200."),
        (3, "PAD-MOUNTED TRANSFORMER, 10'x8' PAD"),
        (4, "CORNER PLAZA, UNIT PAVERS, 616 SF"),
        (5, "STREET TREE IN 5'x5' GRATE (TYP. OF 10)"),
        (6, "CURB RAMP PER CITY STD. 2-05"),
        (7, "VAN-ACCESSIBLE STALL AND SIGN"),
        (8, "RETAIL ENTRY (TYP.)"),
        (9, "TRASH ENCLOSURE, 8' CMU WALLS"),
    ])
    legend(c, RIGHT_X, y)
    scale_bar(c, RIGHT_X, 1.3 * IN, k, 10, 4, "1\" = 10'")
    drawing_title(c, RIGHT_X + 16, 2.5 * IN, "1", "SITE PLAN", "1\" = 10'")


def legend(c, lx, ly):
    c.setFillColor(INK)
    c.setStrokeColor(INK)
    c.setFont("Helvetica-Bold", 8)
    c.drawString(lx, ly, "LEGEND")
    ly -= 16
    items = [("pl", "PROPERTY LINE"), ("bldg", "PROPOSED BUILDING"), ("cl", "STREET CENTERLINE"), ("curb", "CURB AND GUTTER"), ("bio", "BIORETENTION"), ("tree", "STREET TREE")]
    for i, (kind, label) in enumerate(items):
        yy = ly - i * 16
        c.saveState()
        if kind == "pl":
            c.setLineWidth(1.8)
            c.setDash([24, 5, 4, 5])
            c.line(lx, yy, lx + 50, yy)
        elif kind == "bldg":
            c.setLineWidth(2.2)
            c.setFillColor(Color(0.93, 0.93, 0.93))
            c.rect(lx, yy - 4, 50, 9, fill=1)
        elif kind == "cl":
            c.setLineWidth(0.6)
            c.setDash([18, 4, 3, 4])
            c.line(lx, yy, lx + 50, yy)
        elif kind == "curb":
            c.setLineWidth(0.9)
            c.line(lx, yy + 1, lx + 50, yy + 1)
            c.line(lx, yy - 2, lx + 50, yy - 2)
        elif kind == "bio":
            c.setStrokeColor(GREEN)
            c.rect(lx, yy - 4, 50, 9)
            p = c.beginPath()
            p.rect(lx, yy - 4, 50, 9)
            c.clipPath(p, stroke=0, fill=0)
            c.setLineWidth(0.3)
            for j in range(-10, 60, 3):
                c.line(lx + j, yy - 4, lx + j + 9, yy + 5)
        elif kind == "tree":
            c.setLineWidth(0.6)
            c.circle(lx + 25, yy, 6)
        c.restoreState()
        c.setFillColor(INK)
        c.setFont("Helvetica", 7.5)
        c.drawString(lx + 60, yy - 2.5, label)


def grading_sheet(c):
    k = 7.2
    s = Sheet(c, 3.0 * IN, 5.2 * IN, k)
    base_plan(s, screened=True)

    # existing contours: gentle fall from NW (104) to SE (99)
    c.saveState()
    c.setStrokeColor(GREY)
    c.setLineWidth(0.5)
    c.setDash([8, 4])
    for e in range(99, 106):
        # line x + 0.8 y = const, elevation increases toward NW
        const = (104.6 - e) * 60
        pts = []
        for t in range(-24, 252, 4):
            x = t
            y = (x - const) / 1.6 + 75
            pts.append((x, y))
        pts = [q for q in pts if -44 <= q[1] <= 175]
        if len(pts) > 1:
            path = c.beginPath()
            path.moveTo(*s.p(*pts[0]))
            for q in pts[1:]:
                path.lineTo(*s.p(*q))
            c.drawPath(path, stroke=1, fill=0)
            mid = pts[len(pts) // 2]
            c.restoreState()
            s.text(mid[0] + 1, mid[1], f"{e}", size=6, color=GREY)
            c.saveState()
            c.setStrokeColor(GREY)
            c.setLineWidth(0.5)
            c.setDash([8, 4])
    c.restoreState()

    c.setStrokeColor(BLUE)
    c.setFillColor(BLUE)

    # roof drain leaders exit the building at the north wall into a collector
    roof_drains = [(30, 30), (30, 90), (90, 30), (90, 90), (146, 30), (146, 90), (186, 70)]
    c.setLineWidth(0.8)
    for x, y in roof_drains:
        s.circle(x, y, r_pt=4)
        s.text(x + 2, y + 1.5, "RD", size=6, color=BLUE)

    def pipe(pts, label=None, at=0, lab_off=(1, 1.4), angle=0):
        c.saveState()
        c.setStrokeColor(BLUE)
        c.setLineWidth(1.6)
        for a, b in zip(pts, pts[1:]):
            s.line(a, b)
        c.restoreState()
        if label:
            a, b = pts[at], pts[at + 1]
            s.text((a[0] + b[0]) / 2 + lab_off[0], (a[1] + b[1]) / 2 + lab_off[1], label, size=6.5, color=BLUE, angle=angle, anchor="center")

    # interior roof leaders shown dashed (under slab)
    c.saveState()
    c.setDash([6, 3])
    c.setLineWidth(0.8)
    for x in (30, 90, 146):
        s.line((x, 30), (x, 90))
        s.line((x, 90), (x, 118))
    s.line((186, 70), (186, 118))
    c.restoreState()
    s.text(31, 104, "8\" RL", size=6, color=BLUE, angle=90)
    s.text(91, 104, "8\" RL", size=6, color=BLUE, angle=90)
    s.text(147, 104, "8\" RL", size=6, color=BLUE, angle=90)
    s.text(187, 92, "6\" RL", size=6, color=BLUE, angle=90)

    # collector along the north wall to the planter
    pipe([(30, 120), (186, 120)], "10\" PVC SDR-35 @ 1.00%  (156 LF)", lab_off=(0, -3.2))
    pipe([(186, 120), (186, 124)])
    s.text(178, 125.5, "CO", size=6, color=BLUE)
    s.circle(30, 120, r_pt=3)

    # bioretention overflow structure and outfall to the city main in 4th St
    c.setLineWidth(1)
    s.rect(188, 140, 4, 4)
    s.text(184, 142, "OCS-1", size=6.5, color=BLUE, anchor="right")
    pipe([(192, 142), (226, 142)], "12\" PVC @ 1.00%  (34 LF)", lab_off=(0, 1.4))
    c.setLineWidth(1)
    c.setStrokeColor(BLUE)
    s.circle(226, 142, r_pt=6)
    s.text(228.5, 146, "NEW SDMH ON EX. MAIN\nRIM 100.30  INV IN 95.10", size=6, color=BLUE)
    # city main in 4th St
    c.saveState()
    c.setStrokeColor(BLUE)
    c.setLineWidth(2.4)
    c.setDash([14, 4])
    s.line((226, 178), (226, -40))
    s.line((-24, -30), (226, -30))
    c.restoreState()
    s.text(229.5, 40, "EX. 18\" RCP STORM MAIN", size=6.5, color=BLUE, angle=90)
    s.text(60, -28.5, "EX. 24\" RCP STORM MAIN", size=6.5, color=BLUE)
    c.setLineWidth(1)
    s.circle(226, -30, r_pt=7)
    s.text(229, -34, "EX. SDMH\nRIM 98.72\nINV 91.40", size=6, color=BLUE)
    # curb inlets
    for (x, y, nm) in [(150, -14.5, "CI-1"), (214.5, 150, "CI-2")]:
        c.setLineWidth(1)
        s.rect(x - 3, y - 1.5, 6, 3)
        s.text(x, y - 5, nm, size=6, color=BLUE, anchor="center")
    pipe([(150, -16), (150, -30)])

    # spot elevations
    c.setFillColor(INK)
    spots = [(0, 0, "100.42"), (172, 0, "100.08"), (200, 22, "99.86"), (200, 118, "100.95"), (0, 118, "101.38"),
             (40, 0, "TW 100.40"), (110, 0, "TW 100.22"), (186, 11, "99.90"), (210, 0, "TC 99.94"), (100, -14, "TC 100.11"),
             (100, -14.5, "FL 99.61"), (60, 150, "101.12"), (150, 150, "100.74"), (158, 125, "BOT 98.40"), (186, 146, "TOP 99.40")]
    for x, y, t in spots:
        s.circle(x, y, r_pt=1.6, fill=True)
        s.text(x + 1.2, y + 1.2, t, size=6.2, font="Helvetica-Oblique")

    # flow arrows on hardscape
    def flow(a, b, pct):
        c.saveState()
        c.setStrokeColor(INK)
        c.setFillColor(INK)
        s.leader(b, a, "", size=6)
        mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
        s.text(mx, my + 1.2, pct, size=6, anchor="center")
        c.restoreState()
    flow((60, 146), (60, 136), "1.5%")
    flow((186, 20), (186, 4), "2.0%")
    flow((120, -2), (120, -12), "2.0%")
    flow((206, 120), (206, 104), "1.8%")

    s.text(86, 66, "BUILDING FF = 101.50", size=11, font="Helvetica-Bold", anchor="center", color=GREY)
    s.text(86, 63, "ROOF DRAINS (RD) CONNECT TO 8\" LEADERS UNDER SLAB. SEE A-101.", size=7, anchor="center", color=GREY)

    s.text(172, 133.5, "BIORETENTION", size=7, font="Helvetica-Bold", anchor="center", color=BLUE)
    s.text(172, 130.5, "SEE TABLE", size=6, anchor="center", color=BLUE)

    north_arrow(c, 30.0 * IN, 21.6 * IN)
    y = table(c, RIGHT_X, 19.9 * IN, [
        ("STORMWATER SUMMARY", ""), ("ROOF AREA TO PLANTER", "22,984 SF"), ("CORNER PLAZA TO PLANTER", "616 SF"),
        ("TOTAL TREATED", "23,600 SF"), ("PLANTER AREA (4.5% OF TRIB.)", "1,056 SF"), ("DESIGN STORM", "0.9 IN, 24 HR"),
        ("REQUIRED WQ VOLUME", "1,770 CF"), ("PONDING, 12\" DEEP", "1,056 CF"), ("SOIL MEDIA, 18\" @ 25%", "396 CF"),
        ("STONE, 12\" @ 40%", "422 CF"), ("PROVIDED", "1,874 CF")], bold=("TOTAL TREATED", "PROVIDED"))
    y = table(c, RIGHT_X, y, [
        ("PLANTER", ""), ("BOTTOM / OVERFLOW", "98.40 / 99.40"), ("OUTLET", "OCS-1 TO 12\" PVC"), ("UNDERDRAIN", "6\" PERF. PVC")])
    c.setFont("Helvetica-Bold", 8)
    c.drawString(RIGHT_X, y, "SYMBOLS")
    sym = [("RD", "ROOF DRAIN (SEE A-101)"), ("CO", "CLEANOUT"), ("CI", "CURB INLET"), ("100.42", "SPOT ELEVATION"), ("TW / TC / FL", "TOP OF WALK / CURB / FLOW LINE")]
    c.setFont("Helvetica", 7.5)
    for j, (k1, v) in enumerate(sym):
        c.setFillColor(BLUE if j < 3 else INK)
        c.drawString(RIGHT_X, y - 15 - j * 12, k1)
        c.setFillColor(INK)
        c.drawString(RIGHT_X + 70, y - 15 - j * 12, v)
    scale_bar(c, RIGHT_X, 1.3 * IN, k, 10, 4, "1\" = 10'")
    drawing_title(c, RIGHT_X + 16, 2.5 * IN, "1", "GRADING & DRAINAGE", "1\" = 10'")


def shoelace(pts):
    return abs(sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]))) / 2


# Roof drainage bays inside the parapet (ft) and their drains.
P = 1.33
BAYS = [
    ("A", (30, 30), [(P, P), (60, P), (60, 60), (P, 60)]),
    ("B", (30, 90), [(P, 60), (60, 60), (60, 118 - P), (P, 118 - P)]),
    ("C", (90, 30), [(60, P), (120, P), (120, 60), (60, 60)]),
    ("D", (90, 90), [(60, 60), (120, 60), (120, 118 - P), (60, 118 - P)]),
    ("E", (146, 30), [(120, P), (172 - P, P), (172 - P, 22 + P), (172, 22 + P), (172, 60), (120, 60)]),
    ("F", (146, 90), [(120, 60), (172, 60), (172, 118 - P), (120, 118 - P)]),
    ("G", (186, 70), [(172, 22 + P), (200 - P, 22 + P), (200 - P, 118 - P), (172, 118 - P)]),
]


def roof_sheet(c):
    k = 9.0  # 1/8" = 1'-0": 1 ft = 1/8 in = 9 pt
    s = Sheet(c, 1.6 * IN, 4.4 * IN, k)
    c.setStrokeColor(INK)
    c.setFillColor(INK)

    # parapet: outer face on the footprint, inner face 1'-4" in
    c.setLineWidth(2.0)
    s.poly(BLDG)
    inner = [(P, P), (172 - P, P), (172 - P, 22 + P), (200 - P, 22 + P), (200 - P, 118 - P), (P, 118 - P)]
    c.setLineWidth(0.9)
    s.poly(inner)
    s.text(-2.0, 59, "PARAPET, TOP EL. 78'-6\"", size=7, angle=90, anchor="center")

    # ridges between bays (dash-dot), valleys from bay corners to each drain
    c.saveState()
    c.setLineWidth(0.6)
    c.setDash([10, 3, 2, 3])
    for x in (60, 120):
        s.line((x, P), (x, 118 - P))
    s.line((P, 60), (172, 60))
    s.line((172, 22 + P), (172, 118 - P))
    c.restoreState()
    for i, (name, (dx, dy), pts) in enumerate(BAYS, 1):
        c.setLineWidth(0.35)
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        for corner in [(min(xs), min(ys)), (max(xs), min(ys)), (max(xs), max(ys)), (min(xs), max(ys))]:
            s.line(corner, (dx, dy))
        c.setLineWidth(1.0)
        s.circle(dx, dy, r_pt=6)
        s.circle(dx, dy, r_pt=2.5)
        s.text(dx + 1.8, dy - 3.4, f"RD-{i}", size=7, font="Helvetica-Bold")
        s.text(dx + 1.8, dy - 5.2, "+ OD", size=6)
        s.text(dx - 1.6, dy + 2.0, name, size=11, font="Helvetica-Bold", anchor="right", color=GREY)

    def slope(a, b):
        s.leader(b, a, "", size=6)
        mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
        ang = math.degrees(math.atan2(b[1] - a[1], b[0] - a[0]))
        if ang > 90 or ang < -90:
            ang += 180
        s.text(mx, my + 0.9, "1/4\" / FT", size=6, anchor="center", angle=ang)
    for _, (x, y), _ in BAYS:
        slope((x - 20, y), (x - 6, y))

    # mechanical: rooftop units on curbs
    c.setLineWidth(1.0)
    rtus = [(10, 72, 14, 8), (10, 86, 14, 8), (70, 38, 10, 7), (128, 66, 12, 8), (128, 78, 12, 8)]
    for i, (x, y, w, h) in enumerate(rtus, 1):
        s.rect(x, y, w, h, fill=Color(0.88, 0.88, 0.88))
        c.setFillColor(INK)
        s.line((x, y), (x + w, y + h))
        s.line((x, y + h), (x + w, y))
        s.text(x + w / 2, y + h + 1, f"RTU-{i}", size=6.5, anchor="center")
    # stair / elevator penthouse
    c.setLineWidth(1.6)
    s.rect(96, 66, 18, 24, fill=Color(0.82, 0.82, 0.82))
    c.setFillColor(INK)
    s.text(105, 82, "STAIR &\nELEV.\nPENTHOUSE\nEL. 92'-0\"", size=6, anchor="center")
    # roof hatch and skylights
    c.setLineWidth(0.8)
    s.rect(40, 104, 3, 4)
    s.text(44, 105, "ROOF HATCH", size=6)
    for x in (70, 80):
        s.rect(x, 104, 6, 6)
        s.line((x, 104), (x + 6, 110))
    s.text(73, 111.5, "SKYLIGHTS (2)", size=6, anchor="center")

    # green roof (extensive) in bay A
    c.setLineWidth(0.8)
    s.rect(4, 4, 50, 52)
    s.hatch(4, 4, 50, 52, 2.5, color=GREEN, width=0.3)
    c.setFillColor(white)
    s.rect(9, 44, 40, 8, fill=white, stroke=False)
    s.text(29, 49, "EXTENSIVE GREEN ROOF", size=7.5, font="Helvetica-Bold", anchor="center", color=GREEN)
    s.text(29, 46, "50' x 52' = 2,600 SF, 4\" MEDIA", size=6.5, anchor="center", color=GREEN)
    c.setFillColor(INK)
    # solar array in bay F
    c.setLineWidth(0.5)
    n = 0
    for row in range(4):
        for col in range(8):
            x = 124 + col * 5.6
            y = 94 + row * 4.4
            s.rect(x, y, 5.2, 3.6)
            n += 1
    s.text(146, 113, f"PV ARRAY, {n} MODULES", size=6.5, anchor="center")
    # walkway pads
    c.setLineWidth(0.4)
    for x in range(44, 96, 4):
        s.rect(x, 98, 3, 2)
    s.text(70, 96.2, "WALKWAY PADS", size=6, anchor="center")

    # overall dimensions
    s.dim((0, 118), (200, 118), 6, "200'-0\"")
    s.dim((0, 0), (0, 118), 7, "118'-0\"")
    s.dim((0, 0), (60, 0), -5, "60'-0\"")
    s.dim((60, 0), (120, 0), -5, "60'-0\"")
    s.dim((120, 0), (172, 0), -5, "52'-0\"")
    s.dim((172, 22), (200, 22), -4, "28'-0\"")

    rows = [("ROOF DRAINAGE AREAS", "")]
    total = 0
    for i, (name, _, pts) in enumerate(BAYS, 1):
        a = shoelace(pts)
        total += a
        rows.append((f"AREA {name}  (RD-{i})", f"{a:,.0f} SF"))
    rows.append(("TOTAL, INSIDE PARAPET", f"{total:,.0f} SF"))
    y = table(c, RIGHT_X, 19.9 * IN, rows, bold=("TOTAL, INSIDE PARAPET",))
    y = table(c, RIGHT_X, y, [("ROOF ASSEMBLY", ""), ("MEMBRANE", "TPO 60 MIL, ADHERED"), ("INSULATION", "R-30 POLYISO, TAPERED"),
                               ("SLOPE", "1/4\" PER FT TO DRAINS"), ("OVERFLOW", "OD 2\" ABOVE EACH RD"), ("GREEN ROOF", "2,600 SF, SEDUM MAT")])
    north_arrow(c, 30.0 * IN, 3.9 * IN)
    scale_bar(c, 1.6 * IN, 1.2 * IN, k, 8, 4, "1/8\" = 1'-0\"")
    drawing_title(c, 1.3 * IN, 2.6 * IN, "1", "ROOF PLAN", "1/8\" = 1'-0\"")
    print("roof total", total)


def block_sheet(c):
    """A whole urban block at 1" = 20': three buildings, mostly roof."""
    k = 3.6
    s = Sheet(c, 6.65 * IN, 6.5 * IN, k)
    c.setStrokeColor(INK)
    c.setFillColor(INK)
    LW, LD = 300, 220

    # neighbouring blocks across each 84' right-of-way, clipped to the drawing area
    c.saveState()
    clip = c.beginPath()
    clip.rect(0.55 * IN, 0.55 * IN, 27.3 * IN, 22.9 * IN)
    c.clipPath(clip, stroke=0, fill=0)
    c.setStrokeColor(GREY)
    c.setLineWidth(0.8)
    big = 600
    for (x0, y0, x1, y1) in [(-big, -big, -72, -72), (-72 + 0, -big, LW + 72, -72), (LW + 72, -big, big, -72),
                             (-big, -72, -72, LD + 72), (LW + 72, -72, big, LD + 72),
                             (-big, LD + 72, -72, big), (-72, LD + 72, LW + 72, big), (LW + 72, LD + 72, big, big)]:
        s.rect(x0, y0, x1 - x0, y1 - y0)
    for (x0, y0, w, h) in [(-84 - 120, -84 - 90, 120, 90), (10, -84 - 80, 130, 80), (160, -84 - 95, 140, 95), (LW + 84, -84 - 90, 120, 90),
                           (-84 - 110, 20, 110, 180), (LW + 84, 10, 100, 200), (-84 - 120, LD + 84, 120, 90), (0, LD + 84, 180, 80), (200, LD + 84, 100, 85),
                           (LW + 84, LD + 84, 110, 90)]:
        s.rect(x0, y0, w, h)
        s.hatch(x0, y0, w, h, 8, color=LIGHT)
    c.setDash([18, 4, 3, 4])
    c.setLineWidth(0.6)
    s.line((-big, -42), (big, -42))
    s.line((-big, LD + 42), (big, LD + 42))
    s.line((-42, -big), (-42, big))
    s.line((LW + 42, -big), (LW + 42, big))
    c.restoreState()
    c.setStrokeColor(INK)

    # streets: 12' walks, curbs, centerlines 30' out from the property line
    c.setLineWidth(0.9)
    s.poly([(-12, -12), (LW + 12, -12), (LW + 12, LD + 12), (-12, LD + 12)])
    c.setLineWidth(0.25)
    for x in range(-10, LW + 12, 6):
        s.line((x, -12), (x, 0))
        s.line((x, LD), (x, LD + 12))
    for y in range(-10, LD + 12, 6):
        s.line((-12, y), (0, y))
        s.line((LW, y), (LW + 12, y))
    c.setLineWidth(0.6)
    for x in range(20, LW, 40):
        s.circle(x, -6, 8)
        s.circle(x, LD + 6, 8)
    for y in range(30, LD, 40):
        s.circle(-6, y, 8)
        s.circle(LW + 6, y, 8)

    # property line
    c.saveState()
    c.setLineWidth(1.8)
    c.setDash([24, 5, 4, 5])
    s.poly([(0, 0), (LW, 0), (LW, LD), (0, LD)])
    c.restoreState()

    fill = Color(0.93, 0.93, 0.93)
    blds = [
        ("BUILDING A", "8 STORIES · RESIDENTIAL", [(0, 0), (170, 0), (170, 130), (0, 130)]),
        ("BUILDING B", "12 STORIES · OFFICE", [(190, 0), (300, 0), (300, 220), (190, 220)]),
        ("BUILDING C", "3 STORIES · GARAGE + RETAIL", [(0, 150), (120, 150), (120, 220), (0, 220)]),
    ]
    for name, use, pts in blds:
        c.setLineWidth(2.0)
        s.poly(pts, fill=fill)
        c.setFillColor(INK)
        a = shoelace(pts)
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        cx, cy = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
        if name == "BUILDING C":
            continue
        s.text(cx, cy + 6, name, size=11, font="Helvetica-Bold", anchor="center")
        s.text(cx, cy, use, size=7, anchor="center")
        s.text(cx, cy - 6, f"ROOF AREA {a:,.0f} SF", size=7, anchor="center")

    # roof drains on each roof (circles), to give the Count tool something to find
    c.setLineWidth(0.8)
    drains = [(35, 32), (85, 32), (135, 32), (35, 98), (85, 98), (135, 98),
              (218, 40), (272, 40), (218, 110), (272, 110), (218, 180), (272, 180),
              (30, 185), (90, 185)]
    for x, y in drains:
        s.circle(x, y, r_pt=4)
        s.circle(x, y, r_pt=1.5)
    # rooftop equipment
    for x, y, w, h in [(18, 62, 14, 10), (138, 62, 14, 10), (230, 72, 20, 14), (230, 130, 20, 14), (96, 200, 12, 8)]:
        c.setLineWidth(0.8)
        s.rect(x, y, w, h)
        s.line((x, y), (x + w, y + h))
        s.line((x, y + h), (x + w, y))
    # green roof on building C
    s.hatch(4, 154, 112, 62, 4, color=GREEN, width=0.35)
    c.setFillColor(white)
    s.rect(30, 170, 60, 16, fill=white, stroke=False)
    c.setFillColor(INK)
    s.text(60, 180, "BUILDING C", size=11, font="Helvetica-Bold", anchor="center")
    s.text(60, 174, "GREEN ROOF 6,944 SF", size=7, anchor="center", color=GREEN)

    # mid-block paseo and garage ramp
    c.setLineWidth(0.25)
    for y in range(0, LD, 5):
        s.line((170, y), (190, y))
    s.text(180, 110, "PUBLIC PASEO", size=8, font="Helvetica-Bold", anchor="center", angle=90)
    c.setLineWidth(0.8)
    s.rect(124, 190, 62, 24)
    s.text(155, 200, "GARAGE RAMP", size=6.5, anchor="center")
    s.text(155, 195, "TO P1-P3", size=6.5, anchor="center")
    s.rect(124, 136, 62, 10)
    s.text(155, 139.5, "LOADING (2 BERTHS)", size=6.5, anchor="center")

    s.text(150, -28, "HARBOR AVENUE", size=14, font="Helvetica-Bold", anchor="center")
    s.text(150, LD + 22, "7TH AVENUE", size=14, font="Helvetica-Bold", anchor="center")
    s.text(-24, 110, "PINE STREET", size=14, font="Helvetica-Bold", anchor="center", angle=90)
    s.text(LW + 24, 110, "MILL STREET", size=14, font="Helvetica-Bold", anchor="center", angle=-90)

    s.dim((0, 0), (300, 0), -16, "300.00'")
    s.dim((0, 0), (0, 220), 16, "220.00'")
    s.dim((0, 130), (170, 130), -5, "170.0'")
    s.dim((170, 220), (190, 220), 5, "20' PASEO")

    north_arrow(c, 30.0 * IN, 21.6 * IN)
    total = sum(shoelace(p) for _, _, p in blds)
    y = table(c, RIGHT_X, 19.9 * IN, [
        ("SITE DATA", ""), ("BLOCK AREA", "66,000 SF (1.515 AC)"),
        ("BUILDING A ROOF", f"{shoelace(blds[0][2]):,.0f} SF"), ("BUILDING B ROOF", f"{shoelace(blds[1][2]):,.0f} SF"),
        ("BUILDING C ROOF (GREEN)", f"{shoelace(blds[2][2]):,.0f} SF"), ("TOTAL ROOF", f"{total:,.0f} SF ({total / 66000:.1%})"),
        ("PASEO", "4,400 SF"), ("OPEN / SERVICE AREA", "6,900 SF"), ("ROOF DRAINS", f"{len(drains)}"),
    ], bold=("TOTAL ROOF",))
    c.setFont("Helvetica-Bold", 8)
    c.drawString(RIGHT_X, y, "TRY THIS")
    c.setFont("Helvetica", 7.2)
    tips = ["Measure › Area around each roof and", "compare with the table.", "Count the roof drains with Visual search.",
            "Measure › Length along the paseo.", "Scale is already set to 1\" = 20'."]
    for j, t in enumerate(tips):
        c.drawString(RIGHT_X, y - 13 - j * 10, t)
    scale_bar(c, RIGHT_X, 1.3 * IN, k, 20, 4, "1\" = 20'")
    drawing_title(c, RIGHT_X + 16, 2.5 * IN, "1", "BLOCK SITE PLAN", "1\" = 20'")


def main(out_set, out_block):
    c = canvas.Canvas(out_set, pagesize=(W, H))
    c.setTitle("ScottPDF demo plans: Market & 4th (fictional site)")
    c.setAuthor("ScottPDF demo")
    c.setSubject("Sample civil site plans for trying ScottPDF's markup, measure and takeoff tools")
    sheets = [
        ("C-100", "SITE PLAN", "1\" = 10'", site_plan_sheet, ["SITE NOTES",
          "1. BOUNDARY FROM SURVEY BY OTHERS\n    (FICTIONAL), DATED 08/12/26.",
          "2. ALL WORK IN THE PUBLIC RIGHT-OF-WAY\n    PER CITY OF RIVERTON STANDARDS.",
          "3. BUILDING ON PROPERTY LINES ON\n    MARKET ST AND 4TH ST. NO SETBACK.",
          "4. DIMENSIONS TO FACE OF BUILDING\n    OR PROPERTY LINE UNLESS NOTED."]),
        ("C-200", "GRADING &\nDRAINAGE PLAN", "1\" = 10'", grading_sheet, ["DRAINAGE NOTES",
          "1. ELEVATIONS ON CITY DATUM.",
          "2. ROOF RUNOFF IS TREATED IN THE\n    BIORETENTION PLANTER BEFORE\n    DISCHARGE TO THE 4TH ST MAIN.",
          "3. MIN. 2% SLOPE AWAY FROM BUILDING\n    ON ALL HARDSCAPE.",
          "4. CONTRACTOR TO VERIFY EXISTING\n    INVERTS BEFORE CONSTRUCTION."]),
        ("A-101", "ROOF PLAN", "1/8\" = 1'-0\"", roof_sheet, ["ROOF NOTES",
          "1. SLOPE ROOF 1/4\" PER FOOT MIN. TO\n    DRAINS WITH TAPERED INSULATION.",
          "2. EACH ROOF DRAIN (RD) HAS AN\n    OVERFLOW DRAIN (OD) BESIDE IT.",
          "3. KEEP PV ARRAY 4'-0\" CLEAR OF\n    PARAPET AND ROOF HATCH.",
          "4. GREEN ROOF ON ROOT BARRIER\n    OVER TPO MEMBRANE."]),
    ]
    for i, (num, title, scale, fn, notes) in enumerate(sheets, 1):
        fn(c)
        border_and_title(c, num, title, scale, i, len(sheets), notes)
        c.showPage()
    c.save()

    global PROJECT, ADDRESS
    PROJECT, ADDRESS = "RIVERTON YARDS BLOCK 12", "HARBOR AVE & PINE ST, RIVERTON"
    c = canvas.Canvas(out_block, pagesize=(W, H))
    c.setTitle("ScottPDF demo plan: Riverton Yards block (fictional site)")
    c.setAuthor("ScottPDF demo")
    c.setSubject("Sample urban block site plan for trying ScottPDF's measure and takeoff tools")
    block_sheet(c)
    border_and_title(c, "C-101", "BLOCK SITE PLAN", "1\" = 20'", 1, 1, ["SITE NOTES",
        "1. FICTIONAL BLOCK FOR THE SCOTTPDF\n    DEMO. NOT A REAL SITE.",
        "2. ROOF AREAS ARE TO OUTSIDE FACE\n    OF PARAPET.",
        "3. ROOF DRAINS SHOWN FOR TAKEOFF\n    PRACTICE ONLY."])
    c.showPage()
    c.save()


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
