# Limit paywall v2: measurements (Dec 6, 2026, 7:20 PM CT)

Will on v1: "too much going on … More sleek!!!" v2 is sized from the references below.

**Method.** Phone refs (yum.design, Android captures at 780×1638) are scaled to a 393 pt wide frame, about 825 pt tall,
so 1 pt = width / 393. Linear and Superlist are desktop modals, so they're measured as a share of the modal.
Whitespace = the share of pixels within ±30 RGB of the region's dominant background color (script output, refs folder).
CTA heights come from color-run detection; the rest is read off a 25 pt ruler overlay.

| Ref | Groups (distinct elements) | Whitespace | Headline : body | Gaps between groups | Sheet / modal height | CTA h × radius | Colors / accent uses |
|---|---|---|---|---|---|---|---|
| **Asana** "Keep your favorite features" | 5: grabber+X, title, 2-line body, primary, "Maybe later" | **81%** (sheet) | ~20 : 14 pt = 1.4× | 20–24 pt (title→body 10) | **36%** of screen (296/825 pt) | 41 pt × 7 pt (5% / 0.9% of width) | white, ink, gray + 1 accent (blue) used **1×** |
| **Evernote** notebook limit | 6: tag, headline, 1-line body, exit link, art, 2 buttons (+ legal) | **85%** | ~27 : 15 pt = 1.8× | 16–35 pt; ~180 pt of air above the buttons | full screen | 70 pt (2-line) × ~4 pt | black, white, gray + green used **2×** (link, CTA) |
| **Headspace** trial sheet | 6: X, headline, sub, art, 2 plan rows, CTA + caption | 39% in the plan/CTA half (colored rows) | ~28 : 15 pt = 1.9× | plans gap 12 pt, plans→CTA ~20 pt | ~97% sheet (launch paywall) | **58 pt × full pill** | 2 accents (orange plan, blue CTA) |
| **Todoist** upgrade | ~9: art, title, 2 plans, table, due line, CTA, 2 legal lines | 65% | ~26 : 13 pt = 2.0× | 12–24 pt | full screen | 38 pt × ~6 pt (narrow) | red used **4×** (border, pill, check, CTA) |
| **Linear** usage limit (left panel) | 5: icon, 2-line title, body, meter+count, footer (Dismiss · CTA) | **89%** | ~1.25× | ~28–40 pt-equivalents | modal | ~8% of modal height, small radius | red (icon/meter) + purple used **1×** (CTA) |
| **Superlist** list limit | 4 on the left: headline, 3-line body, plan toggle, 2 plan cards | 48% (gradient background drags it down) | ~2.9× | large | modal | pill | purple used about 6× |

**What repeats.** 4–6 groups. Whitespace 80–90% on the clean limit sheets (Asana, Evernote, Linear). Headline is about 1.4–1.9× the body.
About 20–24 pt between groups and about 8–12 pt inside a group. The CTA is the only filled accent block, with about 56 pt being the norm for a full-width
CTA (Headspace 58, Evernote 70, Asana 41). A worded secondary action sits under the CTA (Asana "Maybe later", Linear "Dismiss").
A limit sheet with no plans is ~36% of the screen (Asana), and plan rows add ~120 pt.
One-line benefit lists are not standard on a limit sheet: Asana, Linear and Evernote have none.
A "limit" tag appears on 1 of 6 (Evernote) and is dropped. Apple's in-app purchase guideline needs the price and period visible,
plus Restore. "$X / year" in the row plus one renewal caption covers it (the Headspace caption pattern).

## v1 vs v2 (measured from the renders, 393×852 pt)

| | v1 | v2 | Target from refs |
|---|---|---|---|
| Groups | 12 (pill, X, headline, meter, count line, feed card, 3 benefits, plans, CTA, billing line, browse button, footer) | **6** + 1 caption (headline, line, plans, CTA + caption, Keep browsing, footer) | 4–6 |
| Sheet whitespace | 63% | **85%** | 80–90% |
| Sheet height | 89% (761 pt) | **57% (486 pt)** | Asana 36% + ~120 pt of plans ≈ 50–58% |
| Headline : body | 28 : 15 px | **26 : 16 = 1.6×** | 1.4–1.9× |
| Gap between groups | 10–16 px | **24 pt** (inside groups 8–10) | 20–24 |
| CTA | 56 × 16 radius, with shadow | **56 × 28 (pill), no shadow** | ~56, pill (Headspace) |
| Accent uses | ~12 (pill, 5 meter bars, plan fill/border/radio, save pill, CTA, green checks, green card) | **2**: CTA fill + "Save 81%" text | 1–2 |
| Selected plan | orange fill + orange border | 2 pt ink border + ink radio, white row | non-accent selection |
