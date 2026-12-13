"""Headless click-through of the site in demo mode. Usage: python3 tools/test_ui.py http://localhost:8765/ outdir"""
import sys, re, os
from playwright.sync_api import sync_playwright, expect

BASE, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
errors = []

def shot(page, name, full=True):
    page.screenshot(path=f"{OUT}/{name}.png", full_page=full)

def row_by(page, inp, value):
    idx = page.evaluate("""([sel, v]) => { const rows = [...document.querySelectorAll('table.slots tbody tr')];
        return rows.findIndex(r => { const i = r.querySelector(sel); return i && i.value === v; }); }""", [inp, value])
    assert idx >= 0, f"no row with {inp}={value}"
    return page.locator("table.slots tbody tr").nth(idx)

def count_val(page, inp, value):
    return page.evaluate("([sel, v]) => [...document.querySelectorAll(sel)].filter(i => i.value === v).length", [inp, value])

def signin(page, email):
    page.goto(BASE + "#/signin")
    page.fill("input[type=email]", email)
    page.click("text=Email me a code")
    hint = page.locator(".notice.warn b").first
    expect(hint).to_be_visible(timeout=10000)
    code = hint.inner_text()
    page.fill("input.code-input", code)
    page.click("button:has-text('Sign in')")
    page.wait_for_url(re.compile(r"#/games"), timeout=10000)
    page.wait_for_selector(".game", timeout=10000)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 1280, "height": 900})
    page = ctx.new_page()
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.on("dialog", lambda d: d.accept())

    # ---- public home
    page.goto(BASE + "#/")
    page.wait_for_selector("table.list tbody tr", timeout=15000)
    assert page.locator("table.list tbody tr").count() > 5
    shot(page, "01-home")

    # ---- join request
    page.goto(BASE + "#/join")
    page.fill("input[autocomplete=name]", "Pat Tester")
    page.fill("input[type=email]", "pat.tester@example.com")
    page.fill("input[type=tel]", "555-7777")
    page.select_option("select", "Student")
    page.click("text=Send me a code")
    code = page.locator(".notice.warn b").first.inner_text()
    page.fill("input.code-input", code)
    page.click("button:has-text('Confirm')")
    expect(page.locator("text=Your request is in")).to_be_visible()

    # ---- student
    signin(page, "jordan.example@example.edu")
    shot(page, "02-games-student", full=False)
    card = page.locator(".game", has=page.locator("text=College of the Ozarks"))
    expect(card.locator(".chip.me")).to_contain_text("Camera 6")
    card.locator("input[placeholder^='Note']").fill("Can stay late")
    card.locator("button.Maybe").click()
    expect(page.locator(".toast", has_text="Saved: Maybe")).to_be_visible()
    card.locator("a:has-text('Crew sheet')").click()
    page.wait_for_selector(".sheet .bar")
    assert page.locator(".sheet tr.me").count() >= 1, "my row highlighted"
    assert "6:00 AM" not in page.locator(".sheet-head").inner_text()  # COO is a 2 PM game
    expect(page.locator(".sheet-head")).to_contain_text("9:00 AM")
    assert page.locator("text=Edit crew").count() == 0, "student has no edit button"
    shot(page, "03-crew-sheet")
    page.goto(BASE + "#/me"); page.wait_for_selector("text=Times run")
    shot(page, "04-me", full=False)
    # student blocked from editor
    page.goto(BASE + "#/edit/MBB_vs_COO"); page.wait_for_selector("text=Editors only")
    page.click("text=Sign out")

    # ---- admin
    signin(page, "morgan.staffer@example.edu")
    page.goto(BASE + "#/people"); page.wait_for_selector("text=Waiting for approval")
    page.locator(".row", has=page.locator("text=Pat Tester")).locator("button:has-text('Approve')").click()
    expect(page.locator(".toast", has_text="approved")).to_be_visible()

    page.goto(BASE + "#/edit/MBB_vs_COO")
    page.wait_for_selector("table.slots")
    shot(page, "05-editor")
    # Jordan's availability + note shows in side panel
    expect(page.locator(".side")).to_contain_text("Can stay late")
    # assign Pat (new, approved) to Camera 2
    row_by(page, "input.label", "Camera 2").locator("select.who").select_option("pat.tester@example.com")
    expect(row_by(page, "input.label", "Camera 2").locator(".who-info")).to_contain_text("Not trained")
    # add a Reporter to On-Site
    onsite = page.locator(".crew-block", has=page.locator("h3:has-text('On-Site crew')"))
    onsite.locator(".add-row select").select_option("Reporter")
    onsite.locator(".add-row button").click()
    assert count_val(page, "input.label", "Reporter") == 1
    # add 2 cameras and give one a number -> label updates
    onsite.locator(".add-row select").select_option("Camera Operator")
    onsite.locator(".add-row input.num").fill("2")
    onsite.locator(".add-row button").click()
    row_by(page, "input.label", "Camera").locator("input.num").fill("12")
    assert count_val(page, "input.label", "Camera 12") == 1
    row_by(page, "input.label", "Camera 12").locator("select.cam").select_option("FP-11")
    # schedule: change crew meal offset
    meal = row_by(page, "input.lbl", "Broadcast Crew Meal")
    meal.locator("input.off").fill("-3:30")
    expect(meal.locator("td.t")).to_have_text("10:30 AM")
    # turn off videoboard crew
    page.locator(".crew-toggle", has=page.locator("text=Videoboard crew")).locator("input[type=checkbox]").uncheck()
    expect(page.locator(".crew-block h3:has-text('Videoboard crew')")).to_have_count(0)
    page.locator(".crew-toggle", has=page.locator("text=Videoboard crew")).locator("input[type=checkbox]").check()
    page.click(".sticky-save button.primary")
    expect(page.locator(".toast", has_text="Saved")).to_be_visible(timeout=10000)
    page.wait_for_selector("text=All changes saved")
    shot(page, "06-editor-saved", full=False)

    # crew sheet reflects edits
    page.goto(BASE + "#/game/MBB_vs_COO"); page.wait_for_selector(".sheet .bar")
    sheet = page.locator(".sheet").inner_text()
    assert "Pat Tester" in sheet and "Reporter" in sheet and "Camera 12" in sheet and "Ref PTT" in sheet, "edits on sheet"
    assert "10:30 AM" in sheet

    # build a new game by copying
    page.goto(BASE + "#/edit/MBB_vs_MVSU"); page.wait_for_selector("text=No crew slots yet")
    page.click(".notice button.link")
    page.locator(".modal select").select_option("MBB_vs_COO")
    page.locator(".modal label:has-text('Also copy who was assigned') input").check()
    page.click(".modal button.primary")
    expect(page.locator(".toast", has_text="Copied from")).to_be_visible()
    page.click(".sticky-save button.primary")
    page.wait_for_selector(".sticky-save:has-text('All changes saved')", timeout=10000)
    page.goto(BASE + "#/game/MBB_vs_MVSU"); page.wait_for_selector(".sheet .bar")
    assert "Pat Tester" in page.locator(".sheet").inner_text()

    # unsaved-changes guard + lock
    page.goto(BASE + "#/edit/MBB_vs_MVSU"); page.wait_for_selector("table.slots")
    page.locator("input.note").first.fill("guard test")
    page.click("#nav a:has-text('Games')")
    page.wait_for_selector(".modal:has-text('Leave without saving?')")
    page.click(".modal button:has-text('Cancel')")
    assert "edit/MBB_vs_MVSU" in page.url, "stayed on editor"
    page.click("#nav a:has-text('Games')")
    page.click(".modal button:has-text('Leave')")
    page.wait_for_selector(".game")
    page.goto(BASE + "#/edit/MBB_vs_MVSU"); page.wait_for_selector("table.slots")
    page.click(".sticky-save button:has-text('Lock')")
    page.wait_for_selector(".notice.warn:has-text('Read only')")
    shot(page, "07-locked", full=False)
    page.click(".sticky-save button:has-text('Unlock')")
    page.wait_for_selector(".sticky-save button:has-text('Lock')")

    # mobile layout
    m = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True)
    mp = m.new_page()
    mp.on("pageerror", lambda e: errors.append(f"mobile pageerror: {e}"))
    mp.goto(BASE + "#/"); mp.wait_for_selector("table.list")
    shot(mp, "08-mobile-home", full=False)

    b.close()

print("UI errors:", errors if errors else "none")
print("UI TEST PASSED" if not errors else "UI TEST HAD ERRORS")
