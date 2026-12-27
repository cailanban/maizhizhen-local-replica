#!/usr/bin/env python3
"""真实 YOLO 检测模型训练：
  generic: 11 类通用检测模型（公开小麦病害检测数据集，CC-BY-4.0）
  ebs:     赤霉病单类专用模型（从通用权重微调）
  acbg:    条锈病单类专用模型（从通用权重微调）
训练产出权重复制到 inference/models/ 并汇总真实指标到 inference/models/metrics.json
"""
import argparse, csv, json, os, shutil, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INF = ROOT / "inference"
DS = INF / "datasets" / "wheat"
RUNS = INF / "runs"
MODELS = INF / "models"
BASE_WEIGHT = Path("/Users/jxy/WorkBuddy/2026-08-29-19-01-26/anylabeling/weights/yolov8n.pt")

UNIFIED = ["白粉病", "赤霉病", "小麦叶锈病", "小麦条锈病", "小麦颖枯病", "蚜虫", "纹枯病", "麦蜘蛛", "黑穗病", "全蚀病", "健康"]
SPECIAL = {
    "ebs": {"class_id": 1, "name": "赤霉病", "out": "ebs_yolo.pt", "run": "ebs"},
    "acbg": {"class_id": 3, "name": "小麦条锈病", "out": "yolo_acbg.pt", "run": "acbg"},
}


def build_subset(task):
    spec = SPECIAL[task]
    cid = spec["class_id"]
    sub = INF / "datasets" / f"wheat_{task}"
    if sub.exists():
        shutil.rmtree(sub)
    counts = {}
    for split in ("train", "val", "test"):
        imgs = []
        for lp in sorted((DS / "labels" / split).glob("*.txt")):
            kept = []
            for ln in lp.read_text().splitlines():
                parts = ln.split()
                if len(parts) == 5 and int(parts[0]) == cid:
                    kept.append("0 " + " ".join(parts[1:]))
            if kept:
                imgs.append((lp.stem, kept))
        counts[split] = len(imgs)
        # val 为空时，从 train 划 15% 作为 val
        (sub / "images" / split).mkdir(parents=True, exist_ok=True)
        (sub / "labels" / split).mkdir(parents=True, exist_ok=True)
    # 收集 train/val/test 图像后：若 val 样本太少，用 train 的一部分补
    def link_split(imgs, split, source_split):
        for stem, kept in imgs:
            src_img = DS / "images" / source_split / (stem + ".jpg")
            if not src_img.exists():
                continue
            dst_img = sub / "images" / split / (stem + ".jpg")
            try:
                if dst_img.exists() or dst_img.is_symlink():
                    dst_img.unlink()
                os.symlink(src_img, dst_img)
            except FileExistsError:
                pass
            (sub / "labels" / split / (stem + ".txt")).write_text("\n".join(kept) + "\n")

    def collect(split):
        out = []
        for lp in sorted((DS / "labels" / split).glob("*.txt")):
            kept = []
            for ln in lp.read_text().splitlines():
                parts = ln.split()
                if len(parts) == 5 and int(parts[0]) == cid:
                    kept.append("0 " + " ".join(parts[1:]))
            if kept:
                out.append((lp.stem, kept))
        return out

    tr, va, te = collect("train"), collect("val"), collect("test")
    if len(va) < max(5, int(len(tr) * 0.1)):
        need = max(5, int(len(tr) * 0.1)) - len(va)
        va = va + tr[:need]
        tr = tr[need:]
    link_split(tr, "train", "train")
    link_split(va, "val", "val")
    link_split(te, "test", "test")
    yaml = f"path: {sub}\ntrain: images/train\nval: images/val\ntest: images/test\nnc: 1\nnames:\n  0: {spec['name']}\n"
    (sub / "dataset.yaml").write_text(yaml)
    print(f"[subset {task}] train={len(tr)} val={len(va)} test={len(te)} class={spec['name']}", flush=True)
    return sub / "dataset.yaml", {"train": len(tr), "val": len(va), "test": len(te)}


def read_results_csv(path):
    if not path.exists():
        return None
    rows = list(csv.DictReader(path.open()))
    if not rows:
        return None
    last = rows[-1]
    out = {}
    for k, v in last.items():
        k = k.strip()
        try:
            out[k] = float(v)
        except Exception:
            out[k] = v
    return out


def pick_metric(d, *names):
    for n in names:
        for k in d:
            if n in k:
                return float(d[k]) if isinstance(d[k], (int, float)) else d[k]
    return None


def update_metrics(task, run_dir, epochs, imgsz, subset=None, base=None, classes=None, dataset_stats=None):
    MODELS.mkdir(parents=True, exist_ok=True)
    mf = MODELS / "metrics.json"
    data = json.loads(mf.read_text()) if mf.exists() else {}
    res = read_results_csv(run_dir / "results.csv") or {}
    best = run_dir / "weights" / "best.pt"
    last = run_dir / "weights" / "last.pt"
    weight = best if best.exists() else last
    out_name = "yolov8-best.pt" if task == "generic" else SPECIAL[task]["out"]
    if weight.exists():
        shutil.copy2(weight, MODELS / out_name)
    entry = {
        "task": task,
        "weight": out_name,
        "weight_mb": round((MODELS / out_name).stat().st_size / 1e6, 2) if (MODELS / out_name).exists() else None,
        "epochs": epochs,
        "imgsz": imgsz,
        "trained_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "mAP50": pick_metric(res, "mAP50(B)", "mAP50"),
        "mAP50_95": pick_metric(res, "mAP50-95(B)", "mAP50-95"),
        "precision": pick_metric(res, "precision(B)", "precision"),
        "recall": pick_metric(res, "recall(B)", "recall"),
        "train_box_loss": pick_metric(res, "train/box_loss"),
        "val_box_loss": pick_metric(res, "val/box_loss"),
        "classes": classes if classes is not None else UNIFIED,
        "dataset": dataset_stats,
        "base": base,
        "source_dataset": "InriaXagriscienceFM (AgML, CC-BY-4.0) 小麦病害检测数据集",
    }
    data[task] = entry
    data["updated_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
    mf.write_text(json.dumps(data, ensure_ascii=False, indent=2))
    print("[metrics]", json.dumps({k: entry[k] for k in ("task", "mAP50", "mAP50_95", "precision", "recall", "epochs", "imgsz")}, ensure_ascii=False), flush=True)
    return entry


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--task", required=True, choices=["generic", "ebs", "acbg"])
    ap.add_argument("--epochs", type=int, default=20)
    ap.add_argument("--imgsz", type=int, default=416)
    ap.add_argument("--batch", type=int, default=32)
    ap.add_argument("--device", default="mps")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--model", default="")
    ap.add_argument("--name", default="")
    ap.add_argument("--patience", type=int, default=6)
    ap.add_argument("--lr0", type=float, default=0.01)
    ap.add_argument("--cos", action="store_true")
    args = ap.parse_args()

    os.environ.setdefault("YOLO_VERBOSE", "False")
    from ultralytics import YOLO

    RUNS.mkdir(parents=True, exist_ok=True)
    MODELS.mkdir(parents=True, exist_ok=True)

    if args.task == "generic":
        yaml_path = DS / "dataset.yaml"
        ds_stats = json.loads((DS / "dataset_stats.json").read_text())
        model_path = args.model or str(BASE_WEIGHT)
        run_name = args.name or "generic"
        classes = UNIFIED
        subset = None
    else:
        yaml_path, subset = build_subset(args.task)
        ds_stats = subset
        model_path = args.model or str(RUNS / "generic" / "weights" / "best.pt")
        if not Path(model_path).exists():
            model_path = str(BASE_WEIGHT)
        run_name = args.name or SPECIAL[args.task]["run"]
        classes = [SPECIAL[args.task]["name"]]

    print(f"[train] task={args.task} model={model_path} data={yaml_path} epochs={args.epochs} imgsz={args.imgsz} batch={args.batch} device={args.device}", flush=True)
    model = YOLO(model_path)
    t0 = time.time()
    model.train(
        data=str(yaml_path), epochs=args.epochs, imgsz=args.imgsz, batch=args.batch,
        device=args.device, workers=args.workers, project=str(RUNS), name=run_name, exist_ok=True,
        patience=args.patience, plots=False, verbose=True, seed=42, deterministic=False,
        cache=False, amp=(args.device != "mps"), val=True, lr0=args.lr0, cos_lr=args.cos,
    )
    run_dir = RUNS / run_name
    print(f"[train] finished in {time.time() - t0:.1f}s", flush=True)
    entry = update_metrics(args.task, run_dir, args.epochs, args.imgsz, subset=subset, base=Path(model_path).name, classes=classes, dataset_stats=ds_stats)
    # 在测试集上评估真实指标（best.pt）
    best = MODELS / entry["weight"]
    if best.exists():
        try:
            m = YOLO(str(best))
            metrics = m.val(data=str(yaml_path), imgsz=args.imgsz, device=args.device, split="test", workers=0, verbose=False)
            test_entry = {
                "test_mAP50": float(getattr(metrics.box, "map50", 0)),
                "test_mAP50_95": float(getattr(metrics.box, "map", 0)),
                "test_precision": float(getattr(metrics.box, "mp", 0)),
                "test_recall": float(getattr(metrics.box, "mr", 0)),
            }
            data = json.loads((MODELS / "metrics.json").read_text())
            data[args.task].update(test_entry)
            (MODELS / "metrics.json").write_text(json.dumps(data, ensure_ascii=False, indent=2))
            print("[test]", json.dumps(test_entry), flush=True)
        except Exception as e:
            print("[test-eval-warn]", e, flush=True)


if __name__ == "__main__":
    main()
