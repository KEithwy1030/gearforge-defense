import time
from playwright.sync_api import sync_playwright

URL = "http://127.0.0.1:8947/"
errors = []

def state(page):
    return page.evaluate("""() => { const s = window.__gearforge.state;
      return s ? {phase:s.phase, wave:s.wave, gold:Math.floor(s.gold), coreHp:s.coreHp,
        towers:s.towers.map(t=>[t.kind,t.level,t.spec]), enemies:s.enemies.length} : null }""")

def dispatch(page, action):
    return page.evaluate("(a) => window.__gearforge.scene.dispatch(a).map(e=>e.type)", action)

with sync_playwright() as pw:
    browser = pw.chromium.launch(args=["--disable-dev-shm-usage"])
    page = browser.new_page(viewport={"width": 1280, "height": 720})
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "ERR_" not in m.text else None)
    page.goto(URL)
    page.wait_for_selector("#start-btn:not([disabled])", timeout=60000)
    page.click("#start-btn")
    page.wait_for_selector("#hud.on")
    # 布防：铆钉+迫击+冰冻（金币够时）
    dispatch(page, {"type": "build", "kind": "rivet", "col": 5, "row": 2})
    dispatch(page, {"type": "build", "kind": "mortar", "col": 8, "row": 3})
    page.click("#speed-btn"); page.click("#speed-btn")
    event_seen = False
    spec_done = False
    t0 = time.time()
    while time.time() - t0 < 240:
        st = state(page)
        if st["phase"] == "eventChoice":
            page.wait_for_selector("#event-overlay.on", timeout=10000)
            page.screenshot(timeout=60000, animations="disabled", path="shots/13-event-choice.png")
            print("event at wave", st["wave"])
            page.click("#event-cards .event-card >> nth=0")
            event_seen = True
            page.wait_for_timeout(600)
            continue
        if st["phase"] in ("won", "lost", "reviveOffer"):
            print("end phase", st)
            break
        if st["phase"] == "prep":
            # 花钱：先补冰冻，再升级铆钉到专精
            kinds = [t[0] for t in st["towers"]]
            if "cryo" not in kinds and st["gold"] >= 60:
                dispatch(page, {"type": "build", "kind": "cryo", "col": 4, "row": 6})
            else:
                rivet = page.evaluate("""() => { const s=window.__gearforge.state;
                  const t=s.towers.find(t=>t.kind==='rivet'); return t?{id:t.id,level:t.level}:null }""")
                if rivet and rivet["level"] < 3:
                    dispatch(page, {"type": "upgrade", "towerId": rivet["id"]})
                elif rivet and rivet["level"] == 3 and st["gold"] >= 120:
                    ev = dispatch(page, {"type": "chooseSpec", "towerId": rivet["id"], "spec": "A"})
                    if "specChosen" in ev:
                        spec_done = True
                        print("spec chosen", state(page))
                        page.wait_for_timeout(800)
                        page.screenshot(timeout=60000, animations="disabled", path="shots/14-spec.png")
                        break
                elif st["gold"] >= 110 and "tesla" not in kinds:
                    pass
            page.click("#next-wave-btn")
        page.wait_for_timeout(1200)
    print("final", state(page), "event", event_seen, "spec", spec_done)

    mob = browser.new_page(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    mob.on("pageerror", lambda e: errors.append("mob:" + str(e)))
    mob.goto(URL)
    mob.wait_for_selector("#start-btn:not([disabled])", timeout=60000)
    mob.tap("#start-btn")
    mob.wait_for_selector("#hud.on")
    mob.wait_for_timeout(800)
    mob.screenshot(timeout=60000, animations="disabled", path="shots/15-mobile-prep2.png")
    print("mobile", state(mob))
    browser.close()
print("JS ERRORS:", errors)
