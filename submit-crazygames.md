# Gearforge Defense — CrazyGames Submission

## Title
Gearforge Defense

## One-line pitch
Build clockwork towers, open greedy shortcut gates for bonus bounty, and stop 20 waves of scrap robots from reaching the Heartgear.

## Description
Gearforge Defense is a steampunk tower defense game set inside a living clockwork forge. Scrap robots march along an S-shaped conveyor toward the Heartgear core, and only your towers stand in the way. Place Rivet Gunners, Mortars, Cryo Coils and Tesla Arcs, upgrade them through three levels, then commit each tower to one of two rule-changing specializations — twin barrels or armor-piercing crits, cluster shells or stunning shock rounds, absolute-zero freezes or a frost mark that amplifies all damage. Unlock Rail Snipers, Furnaces and Overclock Beacons between runs, and adapt to flying drones, splitters, shield-bearers, repair bots and a giant golem boss.

Every wave is a bet. Call the next wave early for bonus gold, save your coins to earn interest, or throw open the shortcut gates: enemies that spawn while a gate is open pay bonus bounty (+8% for the first gate, +4% more for the second), but they skip part of your kill zone and may slip past your guns. Spend now or greed one more wave? With 20 waves, event choices, relics, daily seeds and endless mode, no two defenses of the forge play out the same.

## How to play
- **Mouse / Touch:** Click or tap a glowing build pad (or the Build button), then choose a tower to build it.
- **Upgrade / Specialize / Sell:** Click or tap a placed tower to upgrade it, pick its specialization, change targeting, overcharge it, or sell it. The Upgrade button jumps straight to your cheapest next upgrade.
- **Call Wave:** Press the Call Wave button to start the next wave early and earn bonus gold.
- **Shortcut Gates:** Click or tap a gate (or the A / B buttons) to open it for bonus bounty; the first opening of each gate costs gold, closing is free.
- **Skills:** Tap Overload for a 10-second all-tower fire-rate surge, Arc Strike (unlocked after a few runs) to blast an area, or the gift button for a supply airdrop.
- **Workshop:** Spend surplus gold on core plating, an overload branch, or a bounty wager on the next wave.
- **Speed & Pause:** Use the on-screen speed and pause buttons to control the battle.

## Category
Strategy / Tower Defense

## Tags (10)
tower defense, strategy, steampunk, robots, defense, waves, upgrades, base defense, idle strategy, casual strategy

## Age rating
Everyone (7+) — cartoon robot combat, no blood, no gambling, no user-generated content.

## Assets
- **Game build (primary): single file** `crazygames-single/index.html` — everything inlined, no external requests. Rebuild from a frozen `dist/` with `npm run build && npm run build:single`, then verify before uploading (see Internal notes).
- Game build (fallback): `gearforge-defense-crazygames.zip` (contents of `dist/` at zip root, `index.html` at root). Prefer the single file; only fall back to the zip if the portal rejects the single file, and re-verify the zip contents against the same frozen `dist/` first.
- Covers: `covers/cover-1920x1080.png`, `covers/cover-800x1200.png`, `covers/cover-512x512.png`

---

## Internal notes (do not submit)
- **Default language = English (declaration item).** The single-file build injects a shim (`scripts/build_single.py`) that defaults a first-time visitor with no `?lang=` parameter and no saved language choice to English, so the declaration does not depend on the iframe hostname containing "crazygames" (the in-game i18n fallback guesses from the hostname, which the portal embed may not match). Risks that remain: a returning player who previously switched to Chinese keeps Chinese (saved choice wins — intended); if the portal serves the game with a `?lang=zh` parameter it will open in Chinese (check the preview URL). Verify on the exact upload candidate: `npm run qa:single` asserts the no-parameter default is English, and `npm run blind:single` plays it in English to wave 10.
- **Single-file freshness risk:** `crazygames-single/index.html` is a generated artifact and goes stale the moment `src/` or `dist/` changes. Never upload it without rebuilding from the frozen final `dist/` and re-running `qa:single` on that exact file; record the sha256 printed by `build:single` in the submission log. Any code change after QA invalidates the QA result (playbook version-freeze rule).
- No CrazyGames SDK integration yet; share/revive/airdrop/double-core flows fall back to a share modal (native share, or copy link + 3-second wait + claim) with no dead buttons and no reward on cancel. Basic Launch does not require the SDK; Full Launch does (SDK + GameplayStart + rewarded ads) — budget that integration before expecting revenue.
- Analytics: anonymous gameplay events only (no personal data); verify event names/endpoint before submission if the platform asks.
- Covers are crops of `public/assets/cover.png` key art (1920×1080 original; portrait = boss/arc/frost crop, square = frost/mortar/Heartgear crop). The `shots/` screenshots are sparse early-wave frames, so they were not used for covers to avoid a dark, empty thumbnail; use them only as gameplay screenshots if the form requires them.
- Pre-submit checklist: frozen build hash recorded; `qa:single` full pass on the upload candidate; `blind:single` reached wave 10; default-English checked with a clean profile and no `?lang=`; covers uploaded; description numbers match the shipped balance (gate bounty +8%/+4%).
