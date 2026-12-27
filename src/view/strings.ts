// 画面层文案（英文默认，中英齐全）。基础文案在 src/i18n.ts，这里是玩法层扩展键。
import { getLanguage } from '../i18n';

const en = {
  loadingAssets: 'Preparing… {n}%',
  tapPadHint: '★ Build on a glowing tower shadow (Mortar + Crossbow), then hit Call Wave when ready — wave 1 has no countdown.',
  buildHere: 'Build here',
  notEnoughGold: 'Not enough gold',
  lockedAfterRuns: 'Unlocks after {n} runs',
  lockedSkill: 'Lightning locked: finish 3 runs, or 90 coins in the Coin Shop',
  level: 'Level {n}',
  upgradeTo: 'Upgrade · {n}g',
  chooseSpec: 'Choose specialization · {n}g',
  specLockedNote: 'Permanent — sell to undo',
  sellFor: 'Sell · +{n}g',
  maxLevel: 'Max level',
  targetFirst: 'Target: First',
  targetStrong: 'Target: Strongest',
  targetWeak: 'Target: Weakest',
  range: 'Range {n}',
  dps: 'DPS {n}',
  prepIn: 'Wave {n} in {s}s',
  callWave: 'Open the gate — Wave {n}',
  callEarlyBonus: '+{n}g early bonus',
  waveIncoming: 'Wave {n} incoming!',
  waveCleared: 'Wave {n} cleared! +{g}g',
  interestPaid: 'Interest +{n}g',
  furnacePaid: 'Furnaces +{n}g',
  gateBonusFloat: 'Shortcut bounty +{n}',
  gateA: 'Gate Jia',
  gateB: 'Gate Yi',
  gateOpen: 'Open',
  gateClosed: 'Closed',
  gateHint: 'Try Gate Jia now: +6% bounty (2nd gate +3%) on every kill. Enemies shortcut too — closing is free.',
  gateOpened: 'Shortcut open — bounty +6% (2nd gate +3%), path shorter!',
  gateClosedMsg: 'Shortcut closed',
  gateCooldown: 'Gate cooling down…',
  gateSealed: 'This gate is sealed for the run',
  overload: 'Furnace Surge',
  arcStrike: 'Call Lightning',
  arcShort: 'Lightning',
  arcStrikeAim: 'Tap a spot to strike!',
  overloadActive: 'FURNACE SURGE! All towers +150% fire rate — 10s!',
  resonanceActive: 'RESONANCE CARD! All towers +80% damage — 12s, field slowed 35%!',
  globalOcName: 'All-Tower Tempering',
  globalOcCost: '{n}g · stack {n2}',
  recommendedTag: 'Pick',
  globalOcBought: 'All-Tower Tempering: all towers +10% damage (stack {n})!',
  enemiesLeft: '{n} left',
  bossHp: 'BOSS',
  leakMsg: 'The core takes {n} damage!',
  reviveTitle: 'The Heartgear is failing!',
  reviveBody: 'Revive once: core back to 8 HP, field cleared, +100 gold.',
  reviveBtn: 'Revive (ad / share)',
  declineBtn: 'Let it fall',
  revivedMsg: 'The forge roars back to life!',
  airdrop: 'Supply drop +150g',
  airdropBtn: '补给150金 · 余{n}回',
  airdropTitle: 'Twice per run: watch a notice or invite a friend for +150 gold',
  overchargeBtn: 'Tower Tempering · {n}g',
  overchargeDesc: '+20% power compounding, max 6 stacks<br>(now +{n}%)',
  heatZone: 'Hot hearth · +20% damage here',
  goldOverflowHint: 'Gold sitting idle — ascend a specialized tower (560g), All-Tower Tempering, or Workshop: wager/plating/surge branch!',
  gateSealedMsg: 'The shortcut collapsed — that gate is sealed',
  airdropUsed: 'Supply drops used up this run',
  airdropGot: '+150 gold delivered!',
  doubleBtn: 'Double cores',
  doubledMsg: 'Rewards doubled!',
  coresEarned: 'Forge cores earned: {n}',
  cores: 'Forge cores',
  nextUnlock: 'Next unlock: {name} (finish {n} more run(s))',
  newUnlock: 'Unlocked: {name}!',
  codex: 'Codex & Unlocks',
  towersTab: 'Towers',
  enemiesTab: 'Enemies',
  unlocksTab: 'Unlocks',
  relicsTab: 'Relics',
  achievementsTab: 'Feats',
  selectRelic: 'Tap to equip for next run',
  equipped: 'Equipped',
  noRelic: 'No relic equipped',
  howtoBody: `Guard the Heartgear. Hold 20 waves.
• Tap a pad to build; tap a tower
to upgrade.
• Call waves early for bonus gold.
Saved gold earns interest.
• Gate Jia 190g / Yi 280g.
First run: Jia trial-opens free
in waves 1-3. More bounty,
enemies shortcut. Closing is free.
• Furnace Surge: fire 150% faster, 10s.
Resonance card: +80% damage, 12s.
• First spec costs 25% price
and grants a Resonance card.
• Tower Tempering from 30g,
All-Tower Tempering from 45g.
• Workshop: wager 90g, plating 190g,
surge branch 160g.
• Ascend a spec tower for 560g,
at most 2 per run.
• Supply 150g, 2 left: twice per run,
watch an ad or share for 150 gold.
• Lightning trial: free to strike
in waves 1-3. From wave 4, unlock
by finishing 3 runs or 90 coins.
• Wave 1 prep has no countdown.
Build first, call when ready.`,
  pauseTitle: 'Paused',
  speedBtn: '{n}×',
  storySkip: 'Tap to continue',
  comebackWave: 'The Juggernaut comes — show it your finished build!',
  bossPhase2: 'The Rust King raises its shield!',
  bossPhase3: 'The Rust King disables your towers!',
  eventTitle: 'A turn of fortune — choose one',
  eventGain: 'Gain',
  eventCost: 'Cost',
  settlementWin: 'Victory — the forge endures!',
  settlementLose: 'The forge has fallen',
  diedAtWave: 'Fell on wave {n}',
  statKills: 'Kills',
  statLeaks: 'Leaks',
  statGold: 'Gold earned',
  statGate: 'Shortcut bounty',
  statInterest: 'Interest earned',
  statTime: 'Run time',
  leakedWhat: 'What got through',
  dailySeed: 'Daily Seed',
  normalMode: 'Normal',
  hardMode: 'Hard',
  endlessMode: 'Endless',
  overdriveMode: 'Overdrive',
  modeLocked: 'Locked — keep playing to unlock',
  fxQuality: 'Effects',
  fxAuto: 'Auto',
  fxHigh: 'High',
  fxLow: 'Low',
  shareScore: 'Share score card',
  rejected: 'Cannot do that right now',
  furnaceCap: 'Furnace limit reached (3)',
  eliteIncoming: 'Elite spotted!',
  secondTowerHint: 'Gold is enough — build a second tower on the other glowing pad!',
  resonanceChip: 'Resonance {n}s · +80% dmg',
  specResonanceNote: 'First spec 75% off + Resonance card! Spec one tower by wave 5-6, play the card when pressed!',
  shareTitle: 'Share to claim +150 gold',
  shareBody: 'Share the game with a friend, then claim your supply drop. Cancelling the share gives no gold.',
  shareNow: 'Share now',
  shareCopy: 'Copy share link',
  shareClaim: 'I shared — claim +150g',
  shareCancel: 'Not now',
  firstKillHint: 'Nice. Upgrade or build a second tower before wave 2.',
  cryoHint: 'Runners! A Frost Talisman slows them down.',
  workshopBtn: 'Workshop',
  workshopTitle: 'Workshop — spend surplus gold',
  platingName: 'Core Plating · max +4 / heal +3',
  platingDesc: 'Core max +4, heal +3 now, from 190g, max 8 stacks, price rises. Survival vs firepower.',
  platingBought: 'Core plating fitted! Core {n}/{n2}',
  branchDurationName: 'Surge Branch: Long Burn',
  branchDurationDesc: 'Furnace Surge lasts 16s instead of 10s. One-time, permanent branch.',
  branchRapidName: 'Surge Branch: Rapid Cycle',
  branchRapidDesc: 'Furnace Surge cooldown 90s → 45s. One-time, permanent branch.',
  branchChosen: 'Surge Branch locked in!',
  branchDone: 'Branch chosen',
  wagerName: 'Bounty Wager',
  wagerDesc: 'Prep only: pay 90g, next wave enemies +22% HP but bounty x1.55.',
  wagerPlacedMsg: 'Wager on wave {n} (90g): +22% enemy HP, bounty x1.55!',
  wagerActive: 'Wager active',
  resonanceArmedChip: 'Resonance card ready — tap to play (12s)',
  resonanceArmed: 'Resonance card in hand! Tap it: +80% damage for 12s + 35% field slow. Save it for deep pressure!',
  firstRunHint: 'First run: dense first waves, core +5, +40 gold, first spec 75% off, Furnace Surge recharges fast. Wave 1 prep has no countdown.',
  firstRunSupplyMsg: 'First-run supply +{n}g!',
  dockBuild: 'Build tower',
  dockUpgrade: 'Upgrade tower',
  dockSkill: 'Skill',
  dockBuildSub: 'tap a pad',
  dockUpgradeSub: '{name} {n}→{n2}',
  dockSpecSub: '{name} spec',
  dockUpgradeNone: 'Build a tower first',
  dockUpgradeMaxed: 'All maxed — evolve a spec tower / Workshop',
  dockNeedGold: 'need {n}g',
  dockSkillReady: 'Ready · +150%',
  dockSkillCd: '{n}s · +150%',
  dockSkillPrep: 'In combat · +150%',
  goldCanBuy: 'Gold buys: {list}',
  goldBuyBuild: 'tower {n}g',
  goldBuyUpgrade: 'upgrade {n}g',
  goldBuySpec: 'spec {n}g',
  goldBuyGlobal: 'tempering {n}g',
  goldBuyWorkshop: 'workshop from 90g',
  coachUpgradeTitle: 'Upgrade beats building more!',
  coachUpgradeBody: 'Tap your {name}, hit Upgrade ({c}g) — stronger tower.',
  coachGoUpgrade: 'Upgrade now',
  coachSkip: 'Skip',
  coachSkillTitle: 'They are pressing in — fire your skill!',
  coachSkillBody: 'Furnace Surge: every tower fires +150% faster for 10s. Fire it now.',
  coachGoSkill: 'Fire Surge',
  coachSpecTitle: 'Specialization unlocked!',
  coachSpecBody: '{name} hit level 3: pick one of two specializations. No take-backs.',
  coachGoSpec: 'Choose spec',
  codexProgress: '{a}/{b} towers',
  codexNext: '{n} locked · next: {name} after {r} run(s)',
  codexAll: 'All towers unlocked',
  towerPath: 'Path: level 1 → 2 → 3 → Spec {a} / {b} → Ascend to level 5 (560g)',
  buildSheetGoldNote: 'Gold also upgrades towers — tap a built tower to upgrade, specialize, then ascend to level 5',
  unlockShowcase: 'New unlock!',
  sinkHint: 'Surplus gold — ascend a specialized tower (560g) or open the Workshop: wager 90g / plating from 190g / surge branch 160g.',
  evolveBtn: 'Ascend to level 5 · {n}g',
  evolveTag: 'ASCENDED · LEVEL 5',
  evolveCapReached: 'Ascension cap reached (2 per run)',
  evolveNeedGold: 'Save {n} more gold to evolve',
  evolveSaveGoal: 'Save goal: evolve {name} {cost}g · need {n} more',
  evolveReady: 'Ascension ready: {name} {cost}g — tap!',
  towerEvolvedMsg: '{name} ascended to level 5!',
  goldBuyEvolve: 'ascend {n}g',
  overchargeMax: 'Tower Tempering MAX',
  statEvolutions: 'Ascensions',
} as const;

export type ViewKey = keyof typeof en;

const zh: Record<ViewKey, string> = {
  loadingAssets: '备战中 · 已备{n}%',
  tapPadHint: '先建两座塔（霹雳炮加连弩），再开闸迎第1波。布防无时限。',
  buildHere: '在此建塔',
  notEnoughGold: '金币不够',
  lockedAfterRuns: '守完{n}局启封',
  lockedSkill: '雷符还没启封：守完3局启封，或枢币铺子90枢币提前买',
  level: '{n} 级',
  upgradeTo: '进阶 · {n} 金',
  chooseSpec: '择定绝学 · {n} 金',
  specLockedNote: '选定不可改，卖塔是唯一反悔路',
  sellFor: '拆卖 · +{n} 金',
  maxLevel: '已满级',
  targetFirst: '盯防：最前',
  targetStrong: '盯防：最强',
  targetWeak: '盯防：最弱',
  range: '及远{n}',
  dps: '每息杀伤 {n}',
  prepIn: '第 {n} 波 {s} 秒后到',
  callWave: '开闸迎第 {n} 波',
  callEarlyBonus: '早迎赏 +{n} 金',
  waveIncoming: '第 {n} 波来袭！',
  waveCleared: '第 {n} 波守住！+{g} 金',
  interestPaid: '利钱 +{n} 金',
  furnacePaid: '熔炉产出 +{n} 金',
  gateBonusFloat: '捷径赏金 +{n}',
  gateA: '甲门',
  gateB: '乙门',
  gateOpen: '开',
  gateClosed: '关',
  gateHint: '现在试开甲门：每斩一敌，赏金多给6%；第2扇多3%。怪也会抄近道，关门不取分文。',
  gateOpened: '捷径已开——赏金多给6%（第2扇多3%），怪的路也变短了！',
  gateClosedMsg: '捷径已关',
  gateCooldown: '捷径门回气中…',
  gateSealed: '这扇门本局已永久关闭',
  overload: '炉火疾驰',
  arcStrike: '引雷诀',
  arcShort: '雷符',
  arcStrikeAim: '点选落点打击！',
  overloadActive: '炉火疾驰！出手快150% · 10秒',
  resonanceActive: '共鸣牌！杀伤+80% · 12秒 · 怪慢35%',
  globalOcName: '全塔淬火',
  globalOcCost: '{n}金 · {n2}层',
  recommendedTag: '荐',
  globalOcBought: '全塔淬火：全塔杀伤再涨10%，叠到第 {n} 层！',
  enemiesLeft: '剩余 {n}',
  bossHp: '首领',
  leakMsg: '机关枢受了 {n} 点杀伤！',
  reviveTitle: '机关枢要停了！',
  reviveBody: '请人援手续命1次：看完一则工坊告示，或请同守人来援，机关枢回8点、场上傀儡荡平、再补100金。没看完或取消请援，不续命。',
  reviveBtn: '请人援手续命',
  declineBtn: '作罢',
  revivedMsg: '工坊重新轰鸣！',
  airdrop: '天降补给150金',
  airdropBtn: '补给150金 · 余{n}回',
  airdropTitle: '每局2次请人援手：看完一则工坊告示，或请同守人来援，得150金（没看完/取消不发）',
  overchargeBtn: '单塔淬锋 · {n} 金',
  overchargeDesc: '每层+20%，最多6层<br>已涨{n}%',
  heatZone: '旺火地 · 杀伤涨20%',
  goldOverflowHint: '金币在闲置——升格1座绝学塔（560金），或点全塔淬火、进工坊押注、装护甲、择炉火岔路！',
  gateSealedMsg: '捷径塌方——这扇门本局封死了',
  airdropUsed: '补给本局已用完',
  airdropGot: '补给150金送达！',
  doubleBtn: '看告示或递帖·本局枢币翻倍',
  doubledMsg: '本局枢币已翻倍到账！',
  coresEarned: '获得枢币：{n}',
  cores: '枢币',
  nextUnlock: '下一件启封：{name}，再打 {n} 局',
  newUnlock: '已启封：{name}！',
  codex: '图鉴与新得',
  towersTab: '塔',
  enemiesTab: '敌人',
  unlocksTab: '新得链',
  relicsTab: '遗物',
  achievementsTab: '功名册',
  selectRelic: '点选佩带入下一局',
  equipped: '已佩带',
  noRelic: '未佩带遗物',
  howtoBody: `守住右下机关枢，撑满20波。
• 点石台建塔，点塔进阶。
• 早开闸迎敌，得赏金。
留金生利：100金+2，至多+10。
• 甲门190金，乙门280金。
首局前3波甲门不收金试开。
带锁=还没开，开门赏金更多，
怪抄近道。关门不收金。
• 绝技牌随时放。
炉火疾驰：出手快150%，持续10秒。
绝学：塔到3级选的专精。
共鸣牌：绝学送的翻盘牌，
杀伤+80%、持续12秒、怪慢35%，存2张。
淬火、淬锋：花金币，永久增伤。
• 第1座绝学只收25%价，
还送共鸣牌。清完10、16波也送。
• 枢币是局外钱，收局时得。
在图鉴枢币铺子提前启封。
机关枢是棋盘右下那座红灯楼。
怪打它，气血归零就输。别混。
• 单塔淬锋30金起，
全塔淬火45金起，越买越贵。
• 工坊押注90金：怪更硬，赏金+55%。
护甲190金起：上限+4、回3点。
岔路160金。
• 绝学塔560金升格5级，
每局至多2座，打法也会变。
• 补给150金·余2回：
每局2次，点它看告示或递帖，
得150金。没看完/取消不发。
• 雷符前3波可试锋，
点哪打哪；第4波起要启封：
守完3局，或枢币铺子90枢币。
• 第1波布防不倒计时。
建满两塔再开闸。`,
  pauseTitle: '暂歇中',
  speedBtn: '{n}×',
  storySkip: '点按续看',
  comebackWave: '机关巨兽来了——让它见识成型的构筑！',
  bossPhase2: '锈甲王张开了护身罡！',
  bossPhase3: '锈甲王在瘫痪你的塔！',
  eventTitle: '机缘临门 · 择一',
  eventGain: '收益',
  eventCost: '代价',
  settlementWin: '胜利——工坊屹立不倒！',
  settlementLose: '机关枢已停转',
  diedAtWave: '倒在第 {n} 波',
  statKills: '斩获',
  statLeaks: '漏敌',
  statGold: '共得金币',
  statGate: '捷径赏金',
  statInterest: '利钱收入',
  statTime: '本局用时',
  leakedWhat: '漏过去的是',
  dailySeed: '每日机缘',
  normalMode: '普通',
  hardMode: '困难',
  endlessMode: '无尽',
  overdriveMode: '险境',
  modeLocked: '未启封——继续游玩启封',
  fxQuality: '画面特效',
  fxAuto: '按流畅度自动',
  fxHigh: '特效多',
  fxLow: '特效少',
  shareScore: '呈战报',
  rejected: '现在做不了',
  furnaceCap: '熔炉至多3座，已满',
  eliteIncoming: '精锐现身！',
  secondTowerHint: '金币够了——在另一个发光位建第2座塔！',
  resonanceChip: '共鸣 {n}秒 · 杀伤涨80%',
  specResonanceNote: '第1座绝学只收25%价，还发共鸣牌！第5、6波成1座绝学，被压时自己打牌！',
  shareTitle: '请人援手 · 请援得补给150金',
  shareBody: '请人援手：请同守人来援，请援完成后领150金补给。取消请援，不发金。',
  shareNow: '请同守人来援',
  shareCopy: '抄下请援帖',
  shareClaim: '已递帖，领补给150金',
  shareCancel: '暂不',
  firstKillHint: '不错。第 2 波前进阶或建第2座塔。',
  cryoHint: '疾行傀儡来了！冰符塔能拖慢它们。',
  workshopBtn: '工坊',
  workshopTitle: '工坊 · 富余金币花在这里',
  platingName: '机关枢护甲',
  platingDesc: '上限+4，眼下回3点。\n190金起，最多8层。',
  platingBought: '机关枢护甲装好！机关枢 {n}/{n2}',
  branchDurationName: '炉火岔路：长燃',
  branchDurationDesc: '炉火疾驰10秒→16秒。\n选定不改。',
  branchRapidName: '炉火岔路：速转',
  branchRapidDesc: '炉火疾驰回气90秒减至45秒。\n选定不改。',
  branchChosen: '炉火岔路已定型！',
  branchDone: '岔路已定',
  wagerName: '赏金押注',
  wagerDesc: '押90金：下波怪气血+22%，\n赏金+55%。',
  wagerPlacedMsg: '已押注第 {n} 波，90金：怪更硬，赏金多55%！',
  wagerActive: '本波已押注',
  resonanceArmedChip: '共鸣牌在手——点我打出（12秒）',
  resonanceArmed: '共鸣牌到手！自己点牌：全塔杀伤涨80%，持续12秒，怪先慢35%。被压时再打！',
  firstRunHint: '首局：前3波怪潮加密、机关枢+5、开局多40金、第1座绝学25%价、炉火疾驰转得快。第1波布防不倒计时。',
  firstRunSupplyMsg: '首局补给 +{n} 金！',
  dockBuild: '建塔',
  dockUpgrade: '进阶塔',
  dockSkill: '绝技牌',
  dockBuildSub: '点石台',
  dockUpgradeSub: '{name} {n}→{n2}级',
  dockSpecSub: '{name} 绝学',
  dockUpgradeNone: '先建1座塔',
  dockUpgradeMaxed: '已满级——升格绝学塔/开工坊花金币',
  dockNeedGold: '尚缺{n}金',
  dockSkillReady: '绝技已备 · 出手快150%',
  dockSkillCd: '{n}秒后 · 出手快150%',
  dockSkillPrep: '战斗中放 · 出手快150%',
  goldCanBuy: '金币去处：{list}',
  goldBuyBuild: '建塔{n}金',
  goldBuyUpgrade: '进阶{n}金',
  goldBuySpec: '绝学{n}金',
  goldBuyGlobal: '全塔淬火{n}金',
  goldBuyWorkshop: '工坊90金起',
  coachUpgradeTitle: '进阶更划算！',
  coachUpgradeBody: '点{name}，再点「进阶」{c}金，塔更强。', // r16 只说眼前这一步，绝学/共鸣用到时再教
  coachGoUpgrade: '去进阶',
  coachSkip: '略过',
  coachSkillTitle: '怪压过来了——出手！',
  coachSkillBody: '炉火疾驰：全塔出手快150%，持续10秒，现在开。',
  coachGoSkill: '开疾驰',
  coachSpecTitle: '绝学启封！',
  coachSpecBody: '{name}到3级了：绝学择一，选定不改。',
  coachGoSpec: '去择绝学',
  codexProgress: '{a}/{b} 塔',
  codexNext: '还有{n}样没启封 · 下一个：{name}（再打{r}局）',
  codexAll: '塔已全部启封',
  towerPath: '进境：1级→2级→3级→绝学 {a} / {b}\n升格5级 · 560金',
  buildSheetGoldNote: '金币还能进阶：点已建的塔可进阶、择绝学、再升格到5级',
  unlockShowcase: '新启封！',
  sinkHint: '金币有富余——升格1座绝学塔（560金），或进工坊：押注90金、护甲190金起、炉火岔路160金。',
  evolveBtn: '升格5级 · {n} 金',
  evolveTag: '已升格5级',
  evolveCapReached: '本局升格名额已用完（至多2座）',
  evolveNeedGold: '再积 {n} 金就能升格',
  evolveSaveGoal: '攒钱目标：升格{name} {cost}金 · 尚缺 {n}',
  evolveReady: '可以升格了：{name} {cost}金——点我！',
  towerEvolvedMsg: '{name}升格到5级！',
  goldBuyEvolve: '升格{n}金',
  overchargeMax: '单塔淬锋已满层',
  statEvolutions: '升格次数',
};


/** r9 跳行清零：关键短语整词成行，禁在词组中间断行（toast/提示/须知共用）。 */
const KEEP_PHRASES = [
  '持续10秒', '持续12秒', '取消请援', '不续命', '开闸迎第 1 波', '开闸迎第1波', '枢币铺子',
  '一掷300金', '补给150金', '续命补100金', '再补100金', '领双枢币', '共鸣牌', '绝技牌',
  '绝境反杀', '下一件启封', '金币去处', '提前启封', '工坊自出', '守完', '提前买',
  '进工坊', '机关枢', '枢币', '守住', '漏敌',
];
export function keepPhrasesHtml(text: string): string {
  let s = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // k34r17重写 孤行修：还差N金/枢币、守完N局整词保护，不许断在数字与单位之间
  s = s.replace(/还差\s*\d+\s*(?:金|枢币)?/g, (m) => `<span class="keep">${m}</span>`)
    .replace(/守完\s*\d+\s*局/g, (m) => `<span class="keep">${m}</span>`)
    .replace(/再打\s*\d+\s*局/g, (m) => `<span class="keep">${m}</span>`);
  for (const ph of KEEP_PHRASES) {
    // 已被整词 span 包住的片段不再二次包裹（守完已在上面处理）
    if (ph === '守完') continue;
    s = s.split(ph).join(`<span class="keep">${ph}</span>`);
  }
  return s;
}

export function v(key: ViewKey, vars?: Record<string, string | number>): string {
  if (key === 'speedBtn' && getLanguage() === 'zh') {
    return ['1倍速', '2倍速', '3倍速'][Math.max(0, Math.min(2, Number(vars?.n ?? 1) - 1))];
  }
  if (key === 'lockedAfterRuns' && getLanguage() === 'en' && Number(vars?.n) === 1) {
    return 'Unlocks after 1 run';
  }
  let s: string = (getLanguage() === 'zh' ? zh : en)[key] ?? en[key] ?? key;
  if (vars) for (const [k, val] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(val));
  return s;
}
