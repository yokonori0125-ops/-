"""デモ用の顔写真の代わり（シルエット画像）を data/demo-images/<person_id>.png に作る。
実在の人物の写真ではありません。  python3 scripts/gen-demo-images.py"""
import json, hashlib, pathlib
from PIL import Image, ImageDraw, ImageFont

root = pathlib.Path(__file__).resolve().parent.parent
out = root / "data" / "demo-images"
out.mkdir(parents=True, exist_ok=True)
bundle = json.loads((root / "data" / "demo.json").read_text())
try:
    font = ImageFont.truetype("DejaVuSans-Bold.ttf", 64)
except OSError:
    font = ImageFont.load_default()
for p in bundle["people"]:
    h = hashlib.sha1(p["id"].encode()).digest()
    bg = (60 + h[0] % 80, 70 + h[1] % 80, 90 + h[2] % 90)
    W, H = 400, 500
    im = Image.new("RGB", (W, H), bg)
    d = ImageDraw.Draw(im)
    skin = (225, 228, 233)
    d.ellipse((W/2-85, 95, W/2+85, 285), fill=skin)              # 頭
    d.rounded_rectangle((W/2-165, 300, W/2+165, 620), 120, fill=skin)  # 肩
    initials = "".join(w[0] for w in (p.get("name_en") or p["id"]).replace("-", " ").split()[:2]).upper()
    tw = d.textlength(initials, font=font)
    d.text(((W - tw) / 2, 390), initials, font=font, fill=bg)
    im.save(out / f"{p['id']}.png", optimize=True)
print(f"wrote {len(bundle['people'])} images to {out}")
