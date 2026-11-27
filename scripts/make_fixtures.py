"""Generates test PDFs with the layouts that usually make PDF read-aloud sound broken.

Run: python3 scripts/make_fixtures.py  (needs reportlab)
"""
from pathlib import Path

from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

OUT = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
OUT.mkdir(parents=True, exist_ok=True)
W, H = A4


def running(c, page, total):
    c.setFont("Helvetica", 8)
    c.drawString(50, H - 30, "Journal of Everyday Testing, Vol. 3")
    c.drawRightString(W - 50, H - 30, "Smith and Rao")
    c.drawCentredString(W / 2, 25, f"Page {page} of {total}")


def column(c, x, y, lines, size=10, lead=13):
    c.setFont("Helvetica", size)
    for ln in lines:
        if ln == "":
            y -= lead * 0.8
            continue
        if ln.startswith("#"):
            y -= 4
            c.setFont("Helvetica-Bold", 13)
            c.drawString(x, y, ln[1:].strip())
            c.setFont("Helvetica", size)
            y -= lead + 4
            continue
        c.drawString(x, y, ln)
        y -= lead
    return y


def two_column_paper():
    c = canvas.Canvas(str(OUT / "two-column.pdf"), pagesize=A4)
    c.setTitle("Listening to Documents")
    total = 3
    # Page 1: full-width title, then two columns.
    running(c, 1, total)
    c.setFont("Helvetica-Bold", 20)
    c.drawCentredString(W / 2, H - 80, "Listening to Documents")
    c.setFont("Helvetica", 10)
    c.drawCentredString(W / 2, H - 100, "A. Smith and P. Rao")
    left = [
        "#1 Introduction",
        "People increasingly listen to long docu-",
        "ments while commuting. Earlier tools",
        "read every page number aloud [3], which",
        "is distracting (Smith et al., 2021).",
        "",
        "Our reader removes that noise. It runs",
        "on a phone at 5 km from any server.",
    ]
    right = [
        "This column must be read after the left",
        "column, never interleaved with it.",
        "",
        "#2 Method",
        "We tested e.g. tables and lists, i.e.",
        "the parts that usually sound robotic.",
        "The FBI and NASA were not involved.",
    ]
    column(c, 50, H - 140, left)
    column(c, W / 2 + 15, H - 140, right)
    # Footnote marker: tiny raised digit glued to a word in the left column.
    c.setFont("Helvetica", 10)
    c.drawString(50, H - 290, "Battery life matters")
    c.setFont("Helvetica", 6)
    c.drawString(50 + c.stringWidth("Battery life matters", "Helvetica", 10), H - 286, "2")
    c.setFont("Helvetica", 10)
    c.drawString(50, H - 303, "to every listener.")
    c.showPage()

    # Page 2: a table, a list.
    running(c, 2, total)
    y = column(c, 50, H - 80, ["#3 Results", "The results are summarised below.", ""])
    c.setFont("Helvetica", 10)
    rows = [("Device", "Hours", "Score"), ("Phone A", "12", "4.5"), ("Phone B", "9", "3.8"), ("Tablet", "15", "4.9")]
    for r in rows:
        for i, cell in enumerate(r):
            c.drawString(60 + i * 140, y, cell)
        y -= 15
    y -= 10
    column(c, 50, y, ["Key findings:", "• Headers were skipped.", "• Columns were read in order.", "", "Figure 1: Listening time per device."])
    c.showPage()

    # Page 3: references (skipped by default).
    running(c, 3, total)
    column(c, 50, H - 80, ["#4 Conclusion", "Listening works when the noise is gone.", "", "#References", "[1] A. Smith. Reading aloud. 2020.", "[2] P. Rao. Phones. 2019."])
    c.showPage()
    c.save()


def blank_scanned():
    c = canvas.Canvas(str(OUT / "scanned.pdf"), pagesize=A4)
    c.rect(100, 400, 300, 200, fill=1)  # an "image" with no text layer
    c.showPage()
    c.save()


def scanned_text():
    """Two pages of text baked into images (no text layer), like a phone scan."""
    from PIL import Image, ImageDraw, ImageFont
    from reportlab.lib.utils import ImageReader

    def font(size, bold=False):
        for name in (["DejaVuSans-Bold.ttf", "LiberationSans-Bold.ttf"] if bold else ["DejaVuSans.ttf", "LiberationSans-Regular.ttf"]):
            for d in ("/usr/share/fonts/truetype/dejavu/", "/usr/share/fonts/truetype/liberation/"):
                try:
                    return ImageFont.truetype(d + name, size)
                except OSError:
                    pass
        return ImageFont.load_default()

    pages = [
        ("Scanned Memo", ["The quarterly budget was approved on Monday.", "Every team must submit travel plans by Friday.",
                          "Questions about the new policy go to the office manager."]),
        ("Next Steps", ["We will review spending again in three months.", "Thank you for keeping costs under control."]),
    ]
    c = canvas.Canvas(str(OUT / "scanned-text.pdf"), pagesize=A4)
    dpi = 2.5  # pixels per point
    for i, (title, lines) in enumerate(pages, 1):
        img = Image.new("L", (int(W * dpi), int(H * dpi)), 255)
        d = ImageDraw.Draw(img)
        d.text((50 * dpi, 30 * dpi), "ACME Internal Memo", font=font(int(9 * dpi)), fill=0)
        d.text((W * dpi / 2 - 20 * dpi, (H - 40) * dpi), f"Page {i}", font=font(int(9 * dpi)), fill=0)
        d.text((50 * dpi, 90 * dpi), title, font=font(int(22 * dpi), bold=True), fill=0)
        y = 140
        for ln in lines:
            d.text((50 * dpi, y * dpi), ln, font=font(int(12 * dpi)), fill=0)
            y += 18
        c.drawImage(ImageReader(img), 0, 0, W, H)
        c.showPage()
    c.save()


if __name__ == "__main__":
    two_column_paper()
    blank_scanned()
    scanned_text()
    print("fixtures written to", OUT)
