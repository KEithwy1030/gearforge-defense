import sys, time
from playwright.sync_api import sync_playwright

URL = "http://127.0.0.1:8947/"
errors = []

def cell_xy(page, col, row):
    return page.evaluate("""([c, r]) => {
      const s = window.__gearforge.scene;
      return { x: s.ox + (c + 0.5) * s.cell, y: s.oy + (r + 0.5) * s.cell };
    }""", [col, row])

def state(page):
    return page.evaluate("""() => {
      const s = window.__gearforge.state;
      return s ? { phase: s.phase, wave: s.wave, gold: s.gold, coreHp: s.coreHp,
        towers: s.towers.length, enemies: s.enemies.length,
        towerLevels: s.towers.map(t => t.level) } : null;
    }""")

def wait_phase(page, phases, timeout=90):
    t0 = time.time()
    while time.time() - t0 < timeout:
        st = state(page)
        if st and st["phase"] in phases:
            return st
        page.wait_for_timeout(400)
    raise TimeoutError(f"phase not in {phases}, last={state(page)}")

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={"width": 1280, "height": 720})
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(URL)
    page.wait_for_selector("#start-btn:not([disabled])", timeout=30000)
    page.wait_for_timeout(1200)
    page.screenshot(timeout=60000, animations="disabled", path="shots/01-title.png")
    print("title ok", page.inner_text("#start-btn"))

    page.click("#start-btn")
    page.wait_for_selector("#hud.on")
    page.wait_for_timeout(600)
    print("prep", state(page))
    page.screenshot(timeout=60000, animations="disabled", path="shots/02-prep.png")

    # 建塔：点推荐位 (5,2) -> 铆钉枪卡
    p = cell_xy(page, 5, 2); page.mouse.click(p["x"], p["y"])
    page.wait_for_selector("#build-sheet.on")
    page.wait_for_timeout(400)
    page.screenshot(timeout=60000, animations="disabled", path="shots/03-build-menu.png")
    page.click('.build-card[data-kind="rivet"]')
    page.wait_for_timeout(400)
    print("after rivet", state(page))
    # 第二座 (8,3) 迫击炮
    p = cell_xy(page, 8, 3); page.mouse.click(p["x"], p["y"])
    page.wait_for_selector("#build-sheet.on")
    page.click('.build-card[data-kind="mortar"]')
    page.wait_for_timeout(400)
    print("after mortar", state(page))
    assert state(page)["towers"] == 2

    # 开捷径门 A（点门格）再关掉验证冷却提示路径太长，只开
    page.click("#gate-a-btn")
    page.wait_for_timeout(300)
    # 开波 + 3倍速
    page.click("#next-wave-btn")
    page.click("#speed-btn"); page.click("#speed-btn")
    page.wait_for_timeout(5000)
    print("combat", state(page))
    page.screenshot(timeout=60000, animations="disabled", path="shots/04-combat.png")
    # 放过载技能
    page.click("#skill-overload-btn")
    st = wait_phase(page, ["prep", "eventChoice"], timeout=120)
    print("wave1 cleared ->", st)
    page.screenshot(timeout=60000, animations="disabled", path="shots/05-wave-cleared.png")

    # 升级铆钉枪
    p = cell_xy(page, 5, 2); page.mouse.click(p["x"], p["y"])
    page.wait_for_selector("#tower-sheet.on")
    page.wait_for_timeout(300)
    page.screenshot(timeout=60000, animations="disabled", path="shots/06-tower-panel.png")
    page.click("#tower-actions .act-btn:not(.ghost):not(.danger)")
    page.wait_for_timeout(400)
    print("after upgrade", state(page))
    assert 2 in state(page)["towerLevels"]

    # 第二局：不建塔漏怪到死 -> 复活弹窗 -> 放弃 -> 结算
    page.evaluate("window.__gearforge.quitToTitle()")
    page.wait_for_selector("#title-overlay.on")
    page.click("#start-btn")
    page.wait_for_selector("#hud.on")
    page.click("#speed-btn"); page.click("#speed-btn")
    for i in range(6):
        st = state(page)
        if st["phase"] == "reviveOffer":
            break
        if st["phase"] == "prep":
            page.click("#next-wave-btn")
        page.wait_for_timeout(1500)
        st = wait_phase(page, ["prep", "reviveOffer", "lost"], timeout=120)
        print("leak run", st)
        if st["phase"] != "prep":
            break
    page.wait_for_selector("#revive-overlay.on", timeout=10000)
    page.screenshot(timeout=60000, animations="disabled", path="shots/07-revive.png")
    page.click("#revive-decline-btn")
    page.wait_for_selector("#settlement-overlay.on", timeout=10000)
    page.wait_for_timeout(500)
    page.screenshot(timeout=60000, animations="disabled", path="shots/08-settlement.png")
    print("settlement:", page.inner_text("#settlement-title"))
    print(page.inner_text("#settlement-body")[:300])

    # 图鉴
    page.click("#quit-btn")
    page.wait_for_selector("#title-overlay.on")
    page.click("#codex-btn")
    page.wait_for_selector("#codex-overlay.on")
    page.wait_for_timeout(400)
    page.screenshot(timeout=60000, animations="disabled", path="shots/09-codex.png")

    # 手机 390x844
    mob = browser.new_page(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    mob.on("console", lambda m: errors.append("mob:" + m.text) if m.type == "error" else None)
    mob.on("pageerror", lambda e: errors.append("mob:" + str(e)))
    mob.goto(URL)
    mob.wait_for_selector("#start-btn:not([disabled])", timeout=30000)
    mob.wait_for_timeout(1000)
    mob.screenshot(timeout=60000, animations="disabled", path="shots/10-mobile-title.png")
    mob.tap("#start-btn")
    mob.wait_for_selector("#hud.on")
    mob.wait_for_timeout(600)
    p = cell_xy(mob, 5, 2)
    mob.touchscreen.tap(p["x"], p["y"])
    mob.wait_for_selector("#build-sheet.on")
    mob.wait_for_timeout(400)
    mob.screenshot(timeout=60000, animations="disabled", path="shots/11-mobile-build.png")
    mob.tap('.build-card[data-kind="rivet"]')
    mob.wait_for_timeout(400)
    print("mobile after build", state(mob))
    assert state(mob)["towers"] == 1
    mob.tap("#next-wave-btn")
    mob.wait_for_timeout(4000)
    mob.screenshot(timeout=60000, animations="disabled", path="shots/12-mobile-combat.png")
    print("mobile combat", state(mob))

    browser.close()

print("CONSOLE ERRORS:", len(errors))
for e in errors[:20]:
    print(" ERR:", e[:300])
sys.exit(1 if errors else 0)
