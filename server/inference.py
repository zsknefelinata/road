#!/usr/bin/env python3
"""
路面病害 YOLOv8 实例分割推理脚本
支持单张图片或批量目录推理，输出标准JSON。

用法示例:
  python inference.py --model best.pt --source images/ --output result.json
  python inference.py --model best.pt --source image.jpg --conf 0.35 --device 0
"""
import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

import os
# 将 ultralytics 配置目录指向可写位置，避免权限问题
os.environ['YOLO_CONFIG_DIR'] = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.ultralytics')

try:
    from ultralytics import YOLO
    import numpy as np
except ImportError:
    print(json.dumps({"error": "ultralytics/numpy not installed. pip install ultralytics numpy"}), file=sys.stderr)
    sys.exit(1)

# 病害类别映射（与RDD2022/YOLO训练一致）
# 0:D00纵向裂缝, 1:D10横向裂缝, 2:D20龟裂, 3:D40坑槽
CLASS_NAMES = {
    0: {"code": "D00", "type": "longitudinal", "label": "纵向裂缝"},
    1: {"code": "D10", "type": "transverse", "label": "横向裂缝"},
    2: {"code": "D20", "type": "alligator", "label": "龟裂"},
    3: {"code": "D40", "type": "pothole", "label": "坑槽"},
}


def polygon_to_points(poly: "np.ndarray") -> list[list[float]]:
    """将多边形坐标转换为 [x, y] 列表"""
    points = []
    for pt in poly.reshape(-1, 2):
        points.append([round(float(pt[0]), 4), round(float(pt[1]), 4)])
    return points


def run_inference(
    model_path: str,
    image_path: str,
    conf: float = 0.25,
    iou: float = 0.7,
    device: str = "cpu",
    imgsz: int = 1024,
) -> dict[str, Any]:
    """对单张图片或目录执行推理，返回JSON格式结果"""

    model = YOLO(model_path)
    path = Path(image_path)

    if path.is_dir():
        image_files = sorted([
            p for p in path.iterdir()
            if p.suffix.lower() in (".jpg", ".jpeg", ".png", ".bmp", ".webp")
        ])
    else:
        image_files = [path]

    results_all = []
    start_time = time.time()

    for img_file in image_files:
        results = model(
            str(img_file),
            conf=conf,
            iou=iou,
            device=device,
            imgsz=imgsz,
            verbose=False,
        )

        img_h, img_w = results[0].orig_shape[:2]
        detections = []

        if results[0].masks is not None and len(results[0].masks) > 0:
            masks = results[0].masks
            boxes = results[0].boxes

            for i in range(len(masks)):
                cls_id = int(boxes.cls[i])
                conf_val = float(boxes.conf[i])

                if cls_id not in CLASS_NAMES:
                    continue

                # 边界框 [x1, y1, x2, y2]
                xyxy = [float(v) for v in boxes.xyxy[i].cpu().numpy()]

                # 多边形掩膜
                poly_pts = masks.xy[i]
                pts = polygon_to_points(poly_pts)

                # 掩膜像素面积
                mask_data = masks.data[i].cpu().numpy()
                pixel_area = int(np.sum(mask_data > 0.5))

                detection = {
                    "classId": cls_id,
                    "className": CLASS_NAMES[cls_id]["type"],
                    "label": CLASS_NAMES[cls_id]["label"],
                    "confidence": round(conf_val, 4),
                    "bbox": xyxy,
                    "polygon": pts,
                    "pixelArea": pixel_area,
                }
                detections.append(detection)

        results_all.append({
            "imagePath": str(img_file),
            "imageName": img_file.name,
            "width": img_w,
            "height": img_h,
            "detectionCount": len(detections),
            "detections": detections,
        })

    elapsed = round(time.time() - start_time, 3)

    return {
        "modelPath": os.path.abspath(model_path),
        "totalImages": len(image_files),
        "totalDetections": sum(r["detectionCount"] for r in results_all),
        "elapsedSeconds": elapsed,
        "device": device,
        "results": results_all,
        "success": True,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Road Damage YOLOv8 Inference")
    parser.add_argument("--model", required=True, help="Path to .pt model file")
    parser.add_argument("--source", required=True, help="Image path or directory")
    parser.add_argument("--output", default=None, help="Output JSON file path")
    parser.add_argument("--conf", type=float, default=0.25, help="Confidence threshold")
    parser.add_argument("--iou", type=float, default=0.7, help="IoU threshold")
    parser.add_argument("--device", default="cpu", help="Device: cpu, 0, cuda, etc.")
    parser.add_argument("--imgsz", type=int, default=1024, help="Input image size")
    args = parser.parse_args()

    if not os.path.exists(args.model):
        print(json.dumps({"error": f"Model not found: {args.model}"}), file=sys.stderr)
        sys.exit(1)

    if not os.path.exists(args.source):
        print(json.dumps({"error": f"Source not found: {args.source}"}), file=sys.stderr)
        sys.exit(1)

    result = run_inference(
        model_path=args.model,
        image_path=args.source,
        conf=args.conf,
        iou=args.iou,
        device=args.device,
        imgsz=args.imgsz,
    )

    output_json = json.dumps(result, ensure_ascii=False, indent=None)

    if args.output:
        with open(args.output, "w", encoding="utf-8") as f:
            f.write(output_json)

    print(output_json)


if __name__ == "__main__":
    main()
