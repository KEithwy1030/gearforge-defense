# Gearforge Defense — CrazyGames Submission

## Title
Gearforge Defense

## One-line pitch
Build clockwork towers, open greedy shortcut gates for bonus bounty, and stop 20 waves of scrap robots from reaching the Heartgear.

## Description
Gearforge Defense is a steampunk tower defense game set inside a living clockwork forge. Scrap robots march along an S-shaped conveyor toward the Heartgear core, and only your towers stand in the way. Place Rivet Gunners, Mortars and Cryo Coils, upgrade them through three levels, then commit each tower to one of two rule-changing specializations — twin barrels or armor-piercing crits, cluster shells or stunning shock rounds, absolute-zero freezes or a frost mark that amplifies all damage. Unlock Tesla Arcs, Rail Snipers, Furnaces and more between runs, and adapt to flying drones, splitters, shield-bearers, repair bots and a giant golem boss.

Every wave is a bet. Call the next wave early for bonus gold, save your coins to earn interest, or throw open the shortcut gates: enemies that spawn while a gate is open pay +35% bounty per gate, but they skip eight tiles of your kill zone and may slip past your guns. Spend now or greed one more wave? With 20 waves, event choices, relics, daily seeds and endless mode, no two defenses of the forge play out the same.

## How to play
- **Mouse / Touch:** Click or tap a glowing build pad, then choose a tower to build it.
- **Upgrade / Sell:** Click or tap a placed tower to upgrade it, pick its specialization, change targeting, or sell it.
- **Call Wave:** Press the Call Wave button to start the next wave early and earn bonus gold.
- **Shortcut Gates:** Click or tap a gate (or the A / B buttons) to open it for +35% bounty; closing a gate costs gold.
- **Skills:** Click or tap a skill icon (Overload, Arc Strike, Freeze, Repair) when it is ready.
- **Speed & Pause:** Use the on-screen speed and pause buttons to control the battle.

## Category
Strategy / Tower Defense

## Tags (10)
tower defense, strategy, steampunk, robots, defense, waves, upgrades, base defense, idle strategy, casual strategy

## Age rating
Everyone (7+) — cartoon robot combat, no blood, no gambling, no user-generated content.

## Assets
- Game build: `gearforge-defense-crazygames.zip` (contents of `dist/` at zip root, `index.html` at root)
- Covers: `covers/cover-1920x1080.png`, `covers/cover-800x1200.png`, `covers/cover-512x512.png`

---

## Internal notes (do not submit)
- English is the default language and is already live in the build.
- No CrazyGames SDK integration yet; share/revive flows fall back gracefully without the SDK (share-card / fallback path, no dead buttons).
- Analytics: anonymous gameplay events only (no personal data); verify event names/endpoint before submission if the platform asks.
- Covers are crops of `public/assets/cover.png` key art (1920×1080 original; portrait = boss/arc/frost crop, square = frost/mortar/Heartgear crop). The `shots/` screenshots are sparse early-wave frames, so they were not used for covers to avoid a dark, empty thumbnail; use them only as gameplay screenshots if the form requires them.
