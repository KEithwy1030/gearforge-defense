import sys, time
from playwright.sync_api import sync_playwright

URL = "http://127.0.0.1:8947/"
errors = []

def cell_xy(page, col, row):
    return page.evaluate("""([c, r]) => {
      const L = window.__gearforge.scene.layoutInfo;
      const dc = L.portrait ? r : c, dr = L.portrait ? c : r;
      return { x: L.ox + (dc + 0.5) * L.cell, y: L.oy + (dr + 0.5) * L.cell };
    }""", [col, row])

def state(page):
    return page.evaluate("""() => {
      const s = window.__gearforge.state;
      return s ? { phase: s.phase, wave: s.wave, gold: Math.round(s.gold), coreHp: s.coreHp,
        towers: s.towers.length, enemies: s.enemies.length, prep: s.prepSecondsLeft,
        gates: s.gates, oc: s.towers.map(t => t.overcharge ?? 0) } : null;
    }""")

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    # --- cold load timing x3 (fresh contexts) ---
    for i in range(3):
        ctx = browser.new_context(viewport={"width": 1280, "height": 720})
        pg = ctx.new_page()
        t0 = time.time()
        pg.goto(URL)
        pg.wait_for_selector("#start-btn:not([disabled])", timeout=30000)
        print(f"cold load {i+1}: {time.time()-t0:.2f}s to playable title")
        ctx.close()

    page = browser.new_page(viewport={"width": 1280, "height": 720})
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector("#start-btn:not([disabled])", timeout=30000)
    page.wait_for_timeout(800)
    page.screenshot(path="shots/fix-01-title.png")
    page.click("#start-btn")
    page.wait_for_selector("#hud.on")
    page.wait_for_timeout(500)
    print("desktop layout", page.evaluate("window.__gearforge.scene.layoutInfo"))
    print("prep", state(page))

    # build menu: all 7 cards visible without truncation
    p = cell_xy(page, 5, 2); page.mouse.click(p["x"], p["y"])
    page.wait_for_selector("#build-sheet.on")
    page.wait_for_timeout(400)
    cards = page.evaluate("""() => [...document.querySelectorAll('.build-card')].map(c => {
      const r = c.getBoundingClientRect();
      return { kind: c.dataset.kind, left: Math.round(r.left), right: Math.round(r.right),
               visible: r.left >= 0 && r.right <= innerWidth };
    })""")
    print("build cards", cards)
    assert len(cards) == 7 and all(c["visible"] for c in cards), "7th card truncated"
    page.screenshot(path="shots/fix-02-build-menu.png")
    page.click('.build-card[data-kind="rivet"]')
    page.wait_for_timeout(300)
    p = cell_xy(page, 8, 3); page.mouse.click(p["x"], p["y"])
    page.wait_for_selector("#build-sheet.on")
    page.click('.build-card[data-kind="mortar"]')
    page.wait_for_timeout(300)
    assert state(page)["towers"] == 2
    page.click("#gate-a-btn")
    page.wait_for_timeout(300)
    print("gate A", state(page)["gates"])
    page.click("#next-wave-btn")
    page.click("#speed-btn"); page.click("#speed-btn")
    page.wait_for_timeout(6000)
    print("combat", state(page))
    page.screenshot(path="shots/fix-03-combat.png")
    # wait prep wave2
    for _ in range(60):
        if state(page)["phase"] in ("prep", "eventChoice"):
            break
        page.wait_for_timeout(1000)
    print("wave2 prep", state(page))
    if state(page)["phase"] == "eventChoice":
        page.click(".event-card")
        page.wait_for_timeout(400)

    # tower panel: prep countdown must hold + next-wave btn not covered
    p = cell_xy(page, 5, 2); page.mouse.click(p["x"], p["y"])
    page.wait_for_selector("#tower-sheet.on")
    page.wait_for_timeout(300)
    prep1 = state(page)["prep"]
    page.wait_for_timeout(2500)
    prep2 = state(page)["prep"]
    print(f"prep hold check: {prep1:.2f} -> {prep2:.2f}")
    assert abs(prep1 - prep2) < 0.05, "prep countdown burned while panel open"
    btn_top = page.evaluate("""() => {
      const b = document.getElementById('next-wave-btn');
      const r = b.getBoundingClientRect();
      const el = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
      return { hit: el === b || b.contains(el), tag: el && (el.id || el.className) };
    }""")
    print("next-wave hit test with panel open", btn_top)
    page.screenshot(path="shots/fix-04-tower-panel.png")
    # overcharge via panel (gold may be <80; grant via airdrop dispatch is cheat - use evaluate dispatch grantAirdrop)
    page.evaluate("window.__gearforge.scene.dispatch({type:'grantAirdrop'})")
    page.wait_for_timeout(300)
    oc_btn = page.locator("#tower-actions .act-btn", has_text="Overcharge")
    print("overcharge btn", oc_btn.inner_text())
    oc_btn.click()
    page.wait_for_timeout(300)
    print("after overcharge", state(page))
    assert state(page)["oc"][0] == 1
    page.click("#tower-close")
    page.wait_for_timeout(200)
    page.click("#next-wave-btn")  # callable after panel
    page.wait_for_timeout(3000)
    print("wave2 combat", state(page))
    page.screenshot(path="shots/fix-05-wave2.png")

    # --- mobile 390x844 ---
    mob = browser.new_page(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    mob.on("console", lambda m: errors.append("mob:" + m.text) if m.type == "error" else None)
    mob.on("pageerror", lambda e: errors.append("mob:" + str(e)))
    t0 = time.time()
    mob.goto(URL)
    mob.wait_for_selector("#start-btn:not([disabled])", timeout=30000)
    print(f"mobile cold load {time.time()-t0:.2f}s")
    mob.wait_for_timeout(800)
    mob.screenshot(path="shots/fix-06-mobile-title.png")
    mob.tap("#start-btn")
    mob.wait_for_selector("#hud.on")
    mob.wait_for_timeout(500)
    layout = mob.evaluate("window.__gearforge.scene.layoutInfo")
    print("mobile layout", layout)
    assert layout["cell"] >= 40 and layout["boardW"] >= 380, layout
    mob.screenshot(path="shots/fix-07-mobile-prep.png")
    p = cell_xy(mob, 5, 2)
    mob.touchscreen.tap(p["x"], p["y"])
    mob.wait_for_selector("#build-sheet.on")
    mob.wait_for_timeout(400)
    mob.screenshot(path="shots/fix-08-mobile-build.png")
    mob.tap('.build-card[data-kind="rivet"]')
    mob.wait_for_timeout(300)
    p = cell_xy(mob, 8, 3)
    mob.touchscreen.tap(p["x"], p["y"])
    mob.wait_for_selector("#build-sheet.on")
    mob.tap('.build-card[data-kind="mortar"]')
    mob.wait_for_timeout(300)
    print("mobile after build", state(mob))
    assert state(mob)["towers"] == 2
    mob.tap("#next-wave-btn")
    mob.wait_for_timeout(7000)
    print("mobile combat", state(mob))
    mob.screenshot(path="shots/fix-09-mobile-combat.png")
    browser.close()

print("CONSOLE ERRORS:", len(errors))
for e in errors[:20]:
    print(" ERR:", e[:300])
sys.exit(1 if errors else 0)
