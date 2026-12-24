#!/usr/bin/env python3
"""把 dist 打成单文件 crazygames-single/index.html（CrazyGames 单文件上传用）。

做法参考 stardust-guardian/tools/build_single.py，不改游戏逻辑：
- JS bundle / CSS 内联进 HTML；
- 字体、静态 HTML 里的 img/icon、CSS url() 改 data URI；
- 其余图片/音频做 base64 映射，注入垫片拦截运行时加载：
  Phaser loader 的 XHR/fetch/Image src、DOM innerHTML 的 <img>、
  以及内联 style 里的 background:url(assets/...)（建造卡缩略图）。
基于最终 dist 重跑即可：先 `npm run build`，再 `python3 scripts/build_single.py`。
验收：node scripts/qa-discover.mjs --dir crazygames-single（只 serve 单文件目录，
含默认英文断言）；node scripts/blind-discover.mjs --dir crazygames-single --lang en。
默认英文：注入垫片在 bundle 前把未选过语言的新访客默认设为 en（CrazyGames
声明项不靠域名猜测；?lang= 参数与玩家手动切换后的存档选择仍优先）。
"""
import base64
import json
import mimetypes
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, "dist")
OUT = os.path.join(ROOT, "crazygames-single")
MAX_BYTES = 50 * 1024 * 1024  # CrazyGames 上限

if not os.path.isfile(os.path.join(DIST, "index.html")):
    sys.exit("dist/index.html not found — run `npm run build` first")
os.makedirs(OUT, exist_ok=True)
html = open(os.path.join(DIST, "index.html"), encoding="utf-8").read()


def data_uri(path):
    mime = mimetypes.guess_type(path)[0] or "application/octet-stream"
    if path.endswith(".woff2"):
        mime = "font/woff2"
    return f"data:{mime};base64," + base64.b64encode(open(path, "rb").read()).decode()


# ---- 收集 dist 内全部静态资源（相对路径 -> data URI），JS/CSS 单独内联 ----
assets = {}
for dirpath, _dirs, files in os.walk(DIST):
    for fn in sorted(files):
        full = os.path.join(dirpath, fn)
        rel = os.path.relpath(full, DIST).replace(os.sep, "/")
        if rel == "index.html" or rel.endswith((".js", ".css", ".map")):
            continue
        assets[rel] = data_uri(full)

# ---- 静态引用直接改 data URI：url("fonts/x") / url(assets/x) / src= / href= ----
def sub_ref(m):
    ref = m.group(2).removeprefix("./")
    return m.group(1) + assets[ref] + m.group(3) if ref in assets else m.group(0)


html = re.sub(r'(url\(["\']?)([^"\')]+)(["\']?\))', sub_ref, html)
html = re.sub(r'((?:src|href)=["\'])([^"\']+)(["\'])', sub_ref, html)

# ---- CSS 文件内联（若有）----
def inline_css(m):
    rel = m.group(1).removeprefix("./")
    css = open(os.path.join(DIST, rel), encoding="utf-8").read()
    css = re.sub(r'(url\(["\']?)([^"\')]+)(["\']?\))',
                 lambda mm: mm.group(1) + assets[mm.group(2).removeprefix("./")] + mm.group(3)
                 if mm.group(2).removeprefix("./") in assets else mm.group(0), css)
    return "<style>\n" + css + "\n</style>"


html = re.sub(r'<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"[^>]*>', inline_css, html)
html = re.sub(r'<link[^>]+href="([^"]+\.css)"[^>]*>', inline_css, html)

leftover = [r for r in re.findall(r'(?:src|href)=["\']([^"\']+)["\']|url\(["\']?([^"\')]+)', html)
            for r in r if r and not r.startswith(("data:", "http", "#")) and not r.endswith(".js")]
assert not leftover, f"unresolved static refs: {leftover}"

# ---- 运行时垫片：拦截 Phaser loader / DOM img / 内联 style 背景图 ----
shim = """
<script>
(function(){
  var MAP = __ASSET_MAP__;
  function resolve(v){
    if (typeof v !== 'string') return v;
    var k = v.replace(/^\\.\\//, '').split('?')[0];
    return MAP[k] || v;
  }
  var xhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url){
    arguments[1] = resolve(url);
    return xhrOpen.apply(this, arguments);
  };
  if (window.fetch) {
    var origFetch = window.fetch;
    window.fetch = function(input, init){
      if (typeof input === 'string') input = resolve(input);
      return origFetch.call(this, input, init);
    };
  }
  var desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    get: desc.get,
    set: function(v){ desc.set.call(this, resolve(v)); },
    configurable: true, enumerable: desc.enumerable
  });
  // DOM innerHTML <img src="assets/x.png"> 与 style="background:url(assets/x.png)"
  // 解析器绕过 setter，用 MutationObserver 在加载/绘制前改写。
  function fixEl(el){
    if (el.tagName === 'STYLE' && el.textContent && el.textContent.indexOf('url(') >= 0) {
      var fixedCss = el.textContent.replace(/url\\(["']?([^"')]+)["']?\\)/g, function(m, u){
        return MAP[u.replace(/^\\.\\//,'')] ? 'url(' + resolve(u) + ')' : m;
      });
      if (fixedCss !== el.textContent) el.textContent = fixedCss;
    }
    if (el.tagName === 'IMG') {
      var s = el.getAttribute('src');
      if (s && MAP[s.replace(/^\\.\\//,'')]) el.setAttribute('src', resolve(s));
    }
    var st = el.getAttribute && el.getAttribute('style');
    if (st && st.indexOf('url(') >= 0) {
      var fixed = st.replace(/url\\(["']?([^"')]+)["']?\\)/g, function(m, u){
        return MAP[u.replace(/^\\.\\//,'')] ? 'url(' + resolve(u) + ')' : m;
      });
      if (fixed !== st) el.setAttribute('style', fixed);
    }
  }
  function scan(root){
    if (root.nodeType !== 1) return;
    fixEl(root);
    var els = root.querySelectorAll ? root.querySelectorAll('img,[style],style') : [];
    for (var i = 0; i < els.length; i++) fixEl(els[i]);
  }
  // 插入前先改写：MutationObserver 是微任务，背景图在插入瞬间就开始请求，
  // 等观察者回调时 404 已发出（建塔卡缩略图实测）。append/insert 前同步 scan。
  ['appendChild','insertBefore','replaceChild'].forEach(function(m){
    var orig = Node.prototype[m];
    Node.prototype[m] = function(node){
      if (node && node.nodeType === 1) scan(node);
      return orig.apply(this, arguments);
    };
  });
  new MutationObserver(function(muts){
    for (var i = 0; i < muts.length; i++) {
      var added = muts[i].addedNodes;
      for (var j = 0; j < added.length; j++) scan(added[j]);
      if (muts[i].type === 'attributes') fixEl(muts[i].target);
    }
  }).observe(document.documentElement,
    {childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'style']});
})();
</script>
""".replace("__ASSET_MAP__", json.dumps(assets))

# ---- 默认英文垫片（必须在 bundle 之前）：新访客无 ?lang= 且没手动选过语言
# 时默认 en。i18n 本体靠 hostname 含 crazygames 猜英文，iframe 域名不保证
# 含该字样，单文件包直接定死默认值；玩家切中文后 localStorage 有记录，
# 本垫片不再干预。----
lang_shim = """
<script>
(function(){
  try {
    var param = new URLSearchParams(location.search).get('lang');
    if (param !== 'en' && param !== 'zh'
        && !localStorage.getItem('gearforge-defense:lang')) {
      localStorage.setItem('gearforge-defense:lang', 'en');
    }
  } catch (e) { /* localStorage 不可用时落回 i18n 域名判定 */ }
})();
</script>
"""

# ---- JS bundle 内联（垫片必须在 bundle 之前）----
m = re.search(r'<script[^>]+src="(\.?/?assets/[^"]+\.js)"[^>]*></script>', html)
assert m, "bundle script tag not found in dist/index.html"
bundle = open(os.path.join(DIST, m.group(1).removeprefix("./")), encoding="utf-8").read()
bundle = bundle.replace("</script", "<\\/script")
html = html[:m.start()] + lang_shim + shim + '<script type="module">\n' + bundle + "\n</script>" + html[m.end():]

out_path = os.path.join(OUT, "index.html")
open(out_path, "w", encoding="utf-8").write(html)
size = os.path.getsize(out_path)
import hashlib
print(f"{out_path}  {size/1048576:.2f} MB  ({len(assets)} assets inlined, limit 50 MB)")
print(f"sha256 {hashlib.sha256(html.encode('utf-8')).hexdigest()}")
print("default language: en for new visitors (lang shim injected)")
assert size <= MAX_BYTES, f"single file {size/1048576:.2f} MB exceeds 50 MB"
