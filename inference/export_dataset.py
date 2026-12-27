#!/usr/bin/env python3
"""导出公开小麦病害检测数据集（CC-BY-4.0）为 YOLO 格式。
来源:
  1. InriaXagriscienceFM/bread_wheat_wheat_disease_detection (4156 图, 7 类)
  2. InriaXagriscienceFM/bread_wheat_field_wheat_pest_and_disease_8_cl_detection (597 图, 8 类)
输出: inference/datasets/wheat/{images,labels}/{train,val,test}
"""
import io, os, json, random, shutil, sys
from pathlib import Path
import pyarrow.parquet as pq
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "inference" / "datasets" / "wheat"
SRC7 = Path("/tmp/wheat-ds/inria7")
SRC8 = Path("/tmp/wheat-ds/inria8")

UNIFIED = ["白粉病", "赤霉病", "小麦叶锈病", "小麦条锈病", "小麦颖枯病", "蚜虫", "纹枯病", "麦蜘蛛", "黑穗病", "全蚀病", "健康"]
MAP7 = {0: 0, 1: 1, 2: 2, 3: 3, 4: 4, 5: 10, 6: 10}
MAP8 = {0: 5, 1: 0, 2: 6, 3: 7, 4: 2, 5: 8, 6: 1, 7: 9}


def safe_name(name, prefix):
    base = Path(str(name)).name
    for ch in " ()[]#":
        base = base.replace(ch, "_")
    return f"{prefix}_{base}"


def clamp01(v):
    return max(0.0, min(1.0, v))


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    for split in ("train", "val", "test"):
        (OUT / "images" / split).mkdir(parents=True, exist_ok=True)
        (OUT / "labels" / split).mkdir(parents=True, exist_ok=True)

    stats = {"source": "Inria AgML datasets (CC-BY-4.0)", "classes": UNIFIED, "splits": {}, "per_class": {c: {"images": 0, "boxes": 0} for c in UNIFIED}, "total_images": 0, "total_boxes": 0}
    rng = random.Random(42)
    idx8 = []
    idx = 0

    def write_row(row, prefix, split, mapping):
        nonlocal idx
        raw_bytes = row["image"]["bytes"]
        raw_name = row["image"]["path"]
        try:
            im = Image.open(io.BytesIO(raw_bytes))
            w, h = im.size
        except Exception:
            return False
        boxes = row["objects"]["bbox"] or []
        cats = row["objects"]["categories"] or []
        lines = []
        for b, c in zip(boxes, cats):
            if c not in mapping:
                continue
            x1, y1, x2, y2 = [float(v) for v in b]
            x1, x2 = sorted((clamp01(x1 / w), clamp01(x2 / w)))
            y1, y2 = sorted((clamp01(y1 / h), clamp01(y2 / h)))
            bw, bh = x2 - x1, y2 - y1
            if bw <= 0.001 or bh <= 0.001:
                continue
            lines.append(f"{mapping[c]} {(x1 + x2) / 2:.6f} {(y1 + y2) / 2:.6f} {bw:.6f} {bh:.6f}")
        if not lines:
            return False
        stem = f"{prefix}_{idx:06d}_{safe_name(raw_name, 'x')}"
        stem = stem[:120].rsplit(".", 1)[0]
        idx += 1
        ext = ".jpg"
        img_path = OUT / "images" / split / (stem + ext)
        img_path.write_bytes(raw_bytes)
        (OUT / "labels" / split / (stem + ".txt")).write_text("\n".join(lines) + "\n")
        seen = set()
        for ln in lines:
            c = int(ln.split()[0])
            name = UNIFIED[c]
            if c not in seen:
                stats["per_class"][name]["images"] += 1
                seen.add(c)
            stats["per_class"][name]["boxes"] += 1
        stats["splits"][split] = stats["splits"].get(split, 0) + 1
        stats["total_images"] += 1
        stats["total_boxes"] += len(lines)
        return True

    # inria7: keep original split
    for f in sorted(SRC7.glob("*.parquet")):
        pf = pq.ParquetFile(f)
        for gi in range(pf.num_row_groups):
            rows = pf.read_row_group(gi).to_pylist()
            for row in rows:
                split = str(row.get("split") or "train").lower()
                if split in ("validation", "valid", "dev"):
                    split = "val"
                if split not in ("train", "val", "test"):
                    split = "train"
                write_row(row, "d7", split, MAP7)
            print("inria7", f.name, "group", gi, "cum images", stats["total_images"], flush=True)

    # inria8: random split 8:1:1
    for f in sorted(SRC8.glob("*.parquet")):
        pf = pq.ParquetFile(f)
        for gi in range(pf.num_row_groups):
            rows = pf.read_row_group(gi).to_pylist()
            for row in rows:
                idx8.append(row)
    rng.shuffle(idx8)
    n = len(idx8)
    n_train = int(n * 0.8)
    n_val = int(n * 0.1)
    for i, row in enumerate(idx8):
        split = "train" if i < n_train else ("val" if i < n_train + n_val else "test")
        write_row(row, "d8", split, MAP8)
    print("inria8 done, cum images", stats["total_images"], flush=True)

    yaml = f"""path: {OUT}
train: images/train
val: images/val
test: images/test
nc: {len(UNIFIED)}
names:
""" + "\n".join(f"  {i}: {name}" for i, name in enumerate(UNIFIED)) + "\n"
    (OUT / "dataset.yaml").write_text(yaml)
    (OUT / "dataset_stats.json").write_text(json.dumps(stats, ensure_ascii=False, indent=2))
    print("DONE", json.dumps({k: stats[k] for k in ("total_images", "total_boxes", "splits")}, ensure_ascii=False))
    for c, v in stats["per_class"].items():
        print(f"  {c}: images={v['images']} boxes={v['boxes']}")


if __name__ == "__main__":
    main()
