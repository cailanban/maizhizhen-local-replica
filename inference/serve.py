#!/usr/bin/env python3
"""真实 YOLO 推理服务（本地 HTTP，无框架依赖）
POST /predict  JSON: {image_base64, filename, mode: all|generic|ebs|acbg, conf, iou, imgsz}
GET  /health  返回三个真实模型加载状态与训练指标
"""
import base64, io, json, os, sys, time, traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from PIL import Image

os.environ.setdefault("YOLO_VERBOSE", "False")
ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "inference" / "models"
PORT = int(os.environ.get("INFER_PORT", "4180"))
HOST = os.environ.get("INFER_HOST", "127.0.0.1")

UNIFIED = ["白粉病", "赤霉病", "小麦叶锈病", "小麦条锈病", "小麦颖枯病", "蚜虫", "纹枯病", "麦蜘蛛", "黑穗病", "全蚀病", "健康"]
SPECIAL_CLASS = {"ebs": "赤霉病", "acbg": "小麦条锈病"}
WEIGHTS = {"generic": "yolov8-best.pt", "ebs": "ebs_yolo.pt", "acbg": "yolo_acbg.pt"}
# 专用单类模型的生效阈值（按验证集真实分布设定，抑制对非目标图片的误报）
SPECIAL_MIN = {"ebs": 0.30, "acbg": 0.65}

_loaded = {}
_metrics = {}
_device = os.environ.get("INFER_DEVICE", "mps")


def load_metrics():
    global _metrics
    try:
        _metrics = json.loads((MODELS / "metrics.json").read_text())
    except Exception:
        _metrics = {}


def load_models():
    from ultralytics import YOLO
    import torch
    global _loaded, _device
    if _device == "mps" and not torch.backends.mps.is_available():
        _device = "cpu"
    for key, fname in WEIGHTS.items():
        path = MODELS / fname
        if path.exists():
            try:
                _loaded[key] = YOLO(str(path))
                print(f"[infer] loaded {key}: {fname}", flush=True)
            except Exception as e:
                print(f"[infer] FAILED load {key}: {e}", flush=True)
        else:
            print(f"[infer] missing weight {fname}", flush=True)


def iou(a, b):
    ax1, ay1, ax2, ay2 = a
    bx1, by1, bx2, by2 = b
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0:
        return 0.0
    ua = max(0.0, ax2 - ax1) * max(0.0, ay2 - ay1) + max(0.0, bx2 - bx1) * max(0.0, by2 - by1) - inter
    return inter / ua if ua > 0 else 0.0


def run_model(key, img, imgsz, conf, iou_thr):
    model = _loaded.get(key)
    if model is None:
        return []
    res = model.predict(img, imgsz=imgsz, conf=conf, iou=iou_thr, device=_device, verbose=False)[0]
    out = []
    names = res.names or {}
    for box in res.boxes:
        xyxy = [float(v) for v in box.xyxy[0].tolist()]
        c = float(box.conf[0])
        cid = int(box.cls[0])
        if key == "generic":
            cname = names.get(cid) or (UNIFIED[cid] if cid < len(UNIFIED) else str(cid))
            model_tag = "generic"
        else:
            cname = SPECIAL_CLASS[key]
            model_tag = key
        out.append({"class_id": cid, "class_cn": cname, "confidence": round(c, 4), "bbox": [round(v, 1) for v in xyxy], "model": model_tag})
    return out


def fuse(generic, special, special_key, special_name):
    """把专用模型结果与通用结果按同类融合（重叠框置信度加权；专用独有框保留）。"""
    spec_in_class = [d for d in special]
    used = set()
    merged = []
    for g in generic:
        if g["class_cn"] == special_name:
            best_i, best_iou = -1, 0.0
            for i, s in enumerate(spec_in_class):
                v = iou(g["bbox"], s["bbox"])
                if v > best_iou:
                    best_i, best_iou = i, v
            if best_i >= 0 and best_iou >= 0.45:
                s = spec_in_class[best_i]
                used.add(best_i)
                wg, ws = 0.6, 0.4
                fused_conf = min(0.99, g["confidence"] * wg + s["confidence"] * ws + 0.03 * best_iou)
                bbox = [round(g["bbox"][j] * wg + s["bbox"][j] * ws, 1) for j in range(4)]
                merged.append({**g, "confidence": round(fused_conf, 4), "bbox": bbox, "model": f"generic+{special_key}"})
                continue
        merged.append(g)
    for i, s in enumerate(spec_in_class):
        if i not in used:
            merged.append(s)
    return merged


def image_quality(img):
    """真实图像质量评估：清晰度（拉普拉斯方差）、暗像素比、低饱和背景占比。"""
    try:
        import numpy as np
        g = np.asarray(img.convert("L"), dtype=np.float32)
        lap = (
            -4 * g[1:-1, 1:-1] + g[:-2, 1:-1] + g[2:, 1:-1] + g[1:-1, :-2] + g[1:-1, 2:]
        ) if g.shape[0] > 2 and g.shape[1] > 2 else g
        sharp = float(lap.var())
        dark = float((g < 40).mean())
        hsv = np.asarray(img.convert("HSV"), dtype=np.float32)
        sat = hsv[:, :, 1] / 255.0
        val = hsv[:, :, 2] / 255.0
        bg = float(((sat < 0.12) & (val > 0.75)).mean())
        reasons = []
        if sharp < 15:
            reasons.append("画面偏模糊，建议靠近病斑、对准焦再拍")
        if dark > 0.45:
            reasons.append("画面偏暗，建议在自然光下拍摄")
        if bg > 0.6:
            reasons.append("背景占比偏大，建议让病斑占画面 1/3 以上")
        return {"sharpness": round(sharp, 1), "dark_ratio": round(dark, 3), "background_ratio": round(bg, 3), "lab_like": bool(sharp > 120 and bg > 0.35), "reasons": reasons}
    except Exception:
        return {"sharpness": None, "dark_ratio": None, "background_ratio": None, "lab_like": False, "reasons": []}


def predict(payload):
    t0 = time.time()
    raw = base64.b64decode(payload.get("image_base64") or "")
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    w, h = img.size
    mode = payload.get("mode") or "all"
    conf = float(payload.get("conf") or 0.25)
    iou_thr = float(payload.get("iou") or 0.45)
    imgsz = int(payload.get("imgsz") or 416)
    used = []
    dets = []
    if mode in ("all", "generic"):
        dets = run_model("generic", img, imgsz, conf, iou_thr)
        used.append("generic")
    if mode in ("all", "ebs") and "ebs" in _loaded:
        spec = run_model("ebs", img, imgsz, max(0.15, conf * 0.8), iou_thr)
        spec = [d for d in spec if d["confidence"] >= SPECIAL_MIN["ebs"]]
        dets = fuse(dets, spec, "ebs", "赤霉病") if mode == "all" else spec
        used.append("ebs")
    if mode in ("all", "acbg") and "acbg" in _loaded:
        spec = run_model("acbg", img, imgsz, max(0.15, conf * 0.8), iou_thr)
        spec = [d for d in spec if d["confidence"] >= SPECIAL_MIN["acbg"]]
        dets = fuse(dets, spec, "acbg", "小麦条锈病") if mode == "all" else spec
        used.append("acbg")
    # 统一添加归一化框（xywh）
    for d in dets:
        x1, y1, x2, y2 = d["bbox"]
        x1, x2 = max(0.0, min(w, x1)), max(0.0, min(w, x2))
        y1, y2 = max(0.0, min(h, y1)), max(0.0, min(h, y2))
        d["bbox"] = [round(x1, 1), round(y1, 1), round(x2, 1), round(y2, 1)]
        d["bbox_norm"] = [round(x1 / w * 100, 1), round(y1 / h * 100, 1), round((x2 - x1) / w * 100, 1), round((y2 - y1) / h * 100, 1)]
        if d["class_cn"] == "健康":
            d["confidence_basis"] = "model"
        else:
            d["confidence_basis"] = "model"
    dets.sort(key=lambda d: (d["class_cn"] == "健康", -d["confidence"]))
    return {
        "ok": True, "mode": mode, "models_used": used, "image_width": w, "image_height": h,
        "took_ms": int((time.time() - t0) * 1000), "detections": dets, "lesion_count": sum(1 for d in dets if d["class_cn"] != "健康" and d["class_cn"] != "Wheat Ear" and d["class_cn"] != "Wheat Leaf"),
        "device": _device,
        "input_quality": image_quality(img),
    }


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        if os.environ.get("INFER_LOG"):
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def do_GET(self):
        if self.path.startswith("/health"):
            load_metrics()
            self._send(200, {
                "ok": True, "device": _device,
                "models": {k: {"loaded": k in _loaded, "weight": WEIGHTS[k], "metrics": _metrics.get(k, {})} for k in WEIGHTS},
                "classes": UNIFIED,
            })
        else:
            self._send(404, {"detail": "not found"})

    def do_POST(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
            payload = json.loads(self.rfile.read(n) or b"{}")
            if self.path.startswith("/predict"):
                self._send(200, predict(payload))
            else:
                self._send(404, {"detail": "not found"})
        except Exception as e:
            traceback.print_exc()
            self._send(500, {"ok": False, "detail": str(e)})


if __name__ == "__main__":
    load_metrics()
    load_models()
    print(f"[infer] listening on http://{HOST}:{PORT} device={_device} loaded={list(_loaded.keys())}", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
