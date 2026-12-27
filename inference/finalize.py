#!/usr/bin/env python3
"""训练收尾：断点续训结束后，复制最佳权重、写入真实指标并做测试集评估。
用法: /usr/bin/python3 inference/finalize.py [generic|ebs|acbg]
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import train_models as tm  # noqa: E402

from ultralytics import YOLO  # noqa: E402

TASKS = {
    "generic": {"run": "generic", "epochs": 12, "imgsz": 416, "classes": tm.UNIFIED, "base": "yolov8n.pt", "data": tm.DS / "dataset.yaml", "stats": tm.DS / "dataset_stats.json"},
    "ebs": {"run": "ebs", "epochs": 6, "imgsz": 416, "classes": ["赤霉病"], "base": "yolov8-best.pt", "data": tm.INF / "datasets" / "wheat_ebs" / "dataset.yaml", "stats": None},
    "acbg": {"run": "acbg", "epochs": 6, "imgsz": 416, "classes": ["小麦条锈病"], "base": "yolov8-best.pt", "data": tm.INF / "datasets" / "wheat_acbg" / "dataset.yaml", "stats": None},
}


def finalize(task, run_override=None, epochs_override=None):
    cfg = dict(TASKS[task])
    if run_override:
        cfg["run"] = run_override
    if epochs_override:
        cfg["epochs"] = int(epochs_override)
    run_dir = tm.RUNS / cfg["run"]
    stats_path = Path(cfg["stats"]) if cfg["stats"] else (tm.INF / "datasets" / f"wheat_{task}" / "subset_stats.json")
    stats = json.loads(stats_path.read_text()) if stats_path and stats_path.exists() else None
    entry = tm.update_metrics(task, run_dir, cfg["epochs"], cfg["imgsz"], subset=stats if task != "generic" else None, base=cfg["base"], classes=cfg["classes"], dataset_stats=stats)
    best = tm.MODELS / entry["weight"]
    data_yaml = Path(cfg["data"])
    if best.exists() and data_yaml.exists():
        try:
            m = YOLO(str(best))
            metrics = m.val(data=str(data_yaml), imgsz=cfg["imgsz"], device="mps", split="test", workers=0, verbose=False)
            test_entry = {
                "test_mAP50": round(float(getattr(metrics.box, "map50", 0)), 4),
                "test_mAP50_95": round(float(getattr(metrics.box, "map", 0)), 4),
                "test_precision": round(float(getattr(metrics.box, "mp", 0)), 4),
                "test_recall": round(float(getattr(metrics.box, "mr", 0)), 4),
            }
            data = json.loads((tm.MODELS / "metrics.json").read_text())
            data[task].update(test_entry)
            (tm.MODELS / "metrics.json").write_text(json.dumps(data, ensure_ascii=False, indent=2))
            print("[test]", task, json.dumps(test_entry), flush=True)
        except Exception as e:
            print("[test-eval-warn]", task, e, flush=True)
    return entry


if __name__ == "__main__":
    task = sys.argv[1] if len(sys.argv) > 1 else "generic"
    run_override = sys.argv[2] if len(sys.argv) > 2 else None
    epochs_override = sys.argv[3] if len(sys.argv) > 3 else None
    finalize(task, run_override, epochs_override)
    print("FINALIZED", task)
