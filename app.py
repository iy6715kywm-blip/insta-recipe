"""
Insta Recipe — クラウド対応版
レシピの保存はブラウザ側 (localStorage) で行うため DB 不要
"""

import os
import re
import json
import base64
import tempfile

from flask import Flask, request, jsonify, render_template
import instaloader
import anthropic
import requests
import cv2

app = Flask(__name__)
client = anthropic.Anthropic()   # ANTHROPIC_API_KEY を環境変数から自動取得


# ----------------------------------------------------------------
# Instagram 取得
# ----------------------------------------------------------------

def extract_shortcode(url: str):
    for pat in [r'instagram\.com/p/([^/?]+)', r'instagram\.com/reel[s]?/([^/?]+)']:
        m = re.search(pat, url)
        if m:
            return m.group(1)
    return None


def fetch_post_data(url: str) -> dict:
    sc = extract_shortcode(url)
    if not sc:
        raise ValueError("有効な Instagram URL を入力してください")

    L = instaloader.Instaloader(
        download_videos=False, download_video_thumbnails=False,
        download_geotags=False, download_comments=False,
        save_metadata=False, post_metadata_txt_pattern='', quiet=True,
    )
    try:
        post = instaloader.Post.from_shortcode(L.context, sc)
    except Exception as e:
        raise RuntimeError(f"投稿の取得に失敗しました: {e}")

    frames = []
    if post.is_video:
        frames = _download_and_frame(post.video_url)

    return {"caption": post.caption or "", "frames": frames}


def _download_and_frame(video_url: str, max_frames: int = 10) -> list[str]:
    headers = {"User-Agent": "Mozilla/5.0"}
    with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as f:
        path = f.name
    try:
        r = requests.get(video_url, headers=headers, stream=True, timeout=60)
        r.raise_for_status()
        with open(path, "wb") as f:
            for chunk in r.iter_content(1024 * 256):
                f.write(chunk)
        return _extract_frames(path, max_frames)
    finally:
        try: os.unlink(path)
        except OSError: pass


def _extract_frames(path: str, n: int) -> list[str]:
    cap = cv2.VideoCapture(path)
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    fps   = cap.get(cv2.CAP_PROP_FPS) or 30
    dur   = total / fps
    out   = []
    for i in range(min(n, max(1, int(dur)))):
        cap.set(cv2.CAP_PROP_POS_MSEC, (dur / n * i) * 1000)
        ret, frame = cap.read()
        if not ret:
            continue
        h, w = frame.shape[:2]
        if w > 720:
            frame = cv2.resize(frame, (720, int(h * 720 / w)))
        _, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 75])
        out.append(base64.b64encode(buf).decode())
    cap.release()
    return out


# ----------------------------------------------------------------
# Claude API
# ----------------------------------------------------------------

SYSTEM = "あなたは料理レシピの専門家です。インスタグラムの投稿からレシピを抽出し、必ずJSONのみで返してください（コードブロック・説明文不要）。"
SCHEMA = '{"title":"","description":"","servings":"","cook_time":"","ingredients":[{"name":"","amount":""}],"steps":[],"tips":[]}'


def analyze(caption: str, frames: list[str]) -> dict:
    content = []
    if frames:
        content.append({"type": "text", "text": f"動画フレーム（{len(frames)}枚）を確認してください。"})
        for f in frames[:8]:
            content.append({"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": f}})
    if caption:
        content.append({"type": "text", "text": f"【キャプション】\n{caption}"})
    content.append({"type": "text", "text": f"上記からレシピを抽出し、このJSON形式のみで返してください:\n{SCHEMA}"})

    resp = client.messages.create(
        model="claude-sonnet-4-6", max_tokens=2048,
        system=SYSTEM, messages=[{"role": "user", "content": content}],
    )
    text = resp.content[0].text.strip()
    text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.M)
    text = re.sub(r"\s*```$", "", text, flags=re.M)
    m = re.search(r"\{[\s\S]*\}", text)
    return json.loads(m.group() if m else text)


# ----------------------------------------------------------------
# Routes
# ----------------------------------------------------------------

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/extract", methods=["POST"])
def extract():
    url = (request.get_json(silent=True) or {}).get("url", "").strip()
    if not url:
        return jsonify({"error": "URLを入力してください"}), 400
    try:
        data   = fetch_post_data(url)
        recipe = analyze(data["caption"], data["frames"])
        recipe["url"] = url
        return jsonify({"success": True, "recipe": recipe})
    except (ValueError, RuntimeError) as e:
        return jsonify({"error": str(e)}), 400
    except Exception as e:
        return jsonify({"error": f"エラー: {e}"}), 500


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    app.run(host="0.0.0.0", port=port)
