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

# ultralytics 默认把日志 handler 绑在 sys.stdout 上（如 "WARNING Image Read Error"、
# 首次运行的 settings 提示），会污染 stdout，导致调用方 JSON 解析失败。
# 这里把所有输出重定向到 stderr，保证 stdout 只承载最终 JSON。
import logging  # noqa: E402

try:
    from ultralytics.utils import LOGGER as _ULTRA_LOGGER

    for _h in list(_ULTRA_LOGGER.handlers):
        if isinstance(_h, logging.StreamHandler) and not isinstance(_h, logging.FileHandler):
            _h.setStream(sys.stderr)
except Exception:  # noqa: BLE001  日志重定向失败不应影响推理
    pass

# 病害类别元数据（按 RDD2022 编码定义）
# 注意：类别索引必须从模型自身读取（YOLO(model).names），不能假设 0..3 的固定顺序。
# 训练好的模型可能只包含部分类别（例如仅 D00/D20），硬编码索引会导致类别错标。
CLASS_META = {
    "D00": {"type": "longitudinal", "label": "纵向裂缝"},
    "D10": {"type": "transverse", "label": "横向裂缝"},
    "D20": {"type": "alligator", "label": "龟裂"},
    "D40": {"type": "pothole", "label": "坑槽"},
}


def build_class_map(names: dict[int, str]) -> dict[int, dict]:
    """根据模型自带的 names 构建 类别索引 -> 元数据 映射。

    只保留 D00/D10/D20/D40 中的已知类别；其余（如旧版权重的 joint/patching）跳过。
    """
    mapping: dict[int, dict] = {}
    for idx, raw in names.items():
        code = str(raw).strip()
        meta = CLASS_META.get(code) or CLASS_META.get(code.upper())
        if meta:
            mapping[int(idx)] = {"code": code.upper(), **meta}
    return mapping


def polygon_to_points(poly: "np.ndarray") -> list[list[float]]:
    """将多边形坐标转换为 [x, y] 列表"""
    points = []
    for pt in poly.reshape(-1, 2):
        points.append([round(float(pt[0]), 2), round(float(pt[1]), 2)])
    return points


def mask_to_polygons(binary: "np.ndarray", min_area: float = 12.0) -> list[dict[str, Any]]:
    """把二值掩膜转成多边形，**保留孔洞和多个连通域**。

    为什么不能直接用 ultralytics 的 masks.xy：
    它内部是 cv2.findContours(RETR_EXTERNAL) + 只取最大轮廓，环形掩膜中间的洞会被丢掉。
    实测一张裂缝围成圈的照片：真实掩膜 234,473 px，转出来变成 435,265 px（虚高 86%），
    界面上表现为“轮廓糊到圈内的完好路面上”。

    这里改用 RETR_CCOMP，按层级把孔洞挂回各自的外轮廓，前端用 evenodd 填充规则绘制。
    """
    import cv2

    contours, hierarchy = cv2.findContours(binary, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if not contours or hierarchy is None:
        return []
    hierarchy = hierarchy[0]

    components: list[dict[str, Any]] = []
    index_of: dict[int, int] = {}

    # 先收外轮廓
    for i, contour in enumerate(contours):
        if hierarchy[i][3] != -1:
            continue  # 有父级 = 孔洞，第二轮再挂
        if cv2.contourArea(contour) < min_area:
            continue
        index_of[i] = len(components)
        components.append({"outer": polygon_to_points(contour), "holes": []})

    # 再把孔洞挂到父轮廓
    for i, contour in enumerate(contours):
        parent = hierarchy[i][3]
        if parent == -1:
            continue
        if cv2.contourArea(contour) < min_area:
            continue
        slot = index_of.get(parent)
        if slot is None:
            continue
        components[slot]["holes"].append(polygon_to_points(contour))

    # 面积大的排前面，前端标签取第一个点也更稳定
    components.sort(key=lambda c: -abs(_poly_area_px(c["outer"])))
    return components


def _cone_suppress_rects(bgr: "np.ndarray", min_area: int = 800) -> list[tuple[int, int, int, int]]:
    """找出图中橙色/红色交通锥桶本体，返回其“锥桶 + 黑色底座”的抑制矩形。

    为什么需要这一步：
    锥桶底座的黑色塑料在灰度上和沥青灌缝几乎一样，模型会把裂缝掩膜顺着底座
    描边一路吸上去（实测把整个雪糕筒套进了裂缝轮廓）。模型本身没能力区分，
    只能在后处理里把锥桶区域从掩膜中挖掉。

    识别思路：
    1. 锥桶本体是橙/红色，HSV 上很稳定，先框出本体；
    2. 底座虽黑，但一定紧贴在本体正下方，于是从本体底边往下扫，找连续变暗的一段，
       到第一个重新变亮的行为止——这就是底座的下沿（盲猜固定比例在远距离锥桶上会短一截）。
    """
    import cv2

    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    lower = (0, 90, 70)
    upper = (30, 255, 255)
    mask = cv2.inRange(hsv, np.array(lower, np.uint8), np.array(upper, np.uint8))
    # 红色在 HSV 里跨 0° 首尾，需补一段
    mask |= cv2.inRange(hsv, np.array((150, 90, 70), np.uint8), np.array((180, 255, 255), np.uint8))

    # 锥桶身上有白色反光环，会把橙色打断成几段；用偏高的核做闭运算把上下两段接回整体
    kernel = np.ones((25, 15), np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)

    value = hsv[:, :, 2]
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    img_h, img_w = bgr.shape[:2]
    rects: list[tuple[int, int, int, int]] = []

    for contour in contours:
        if cv2.contourArea(contour) < min_area:
            continue
        x, y, w, h = cv2.boundingRect(contour)
        # 锥桶是竖长条：太扁的多半是路面黄线、车身反光
        if h < w * 0.8 or w < 10 or h < 20:
            continue

        # 沿本体正下方的窄带向下找暗色底座，遇到连续亮行就停。
        # 判定阈值锚在本体宽度上：底座至少不会比本体窄，比“占窄带宽度比例”更抗两侧干扰。
        pad = max(12, int(w * 0.5))
        sx1, sx2 = max(0, x - pad), min(img_w, x + w + pad)
        need_dark = max(8, int(w * 0.5))
        body_bottom = y + h
        base_bottom = body_bottom
        dark_rows = 0
        for row in range(body_bottom, min(img_h, body_bottom + int(h * 2.4))):
            dark = int((value[row, sx1:sx2] < 75).sum())
            if dark >= need_dark:
                base_bottom = row
                dark_rows += 1
            elif dark_rows >= 3:
                break  # 已经吃进底座、又遇到亮行 → 底座结束

        if dark_rows < 3:
            # 没扫到明显的底座（浅色地面/底座被遮挡），退回按高度比例估
            base_bottom = body_bottom + int(h * 0.4)

        # 底座比本体向两侧张开，矩形要按底座的宽度放开，否则只剩两条底座边缘给模型去描。
        # 底沿再往下留一点：扫描阈值偏保守，实测会短 8~10px，正好是底座前脸的厚度。
        rects.append((
            max(0, x - pad),
            max(0, y - 2),
            min(img_w, x + w + pad),
            min(img_h, base_bottom + max(8, int(h * 0.25))),
        ))

    rects.sort(key=lambda r: -((r[2] - r[0]) * (r[3] - r[1])))
    return rects


def suppress_cone_bases(binary: "np.ndarray", rects: list[tuple[int, int, int, int]],
                        min_overlap: int = 30, keep_ratio: float = 0.10) -> tuple["np.ndarray", bool]:
    """把锥桶区域从掩膜中挖掉。返回 (新掩膜, 是否发生了修改)。

    两道保护：
    - 矩形内掩膜像素 < min_overlap 视为不相关，不动；
    - 挖完之后剩余面积不足原来的 keep_ratio 时判定为误伤，整体放弃这次抑制。
    """
    if not rects or binary.size == 0:
        return binary, False

    keep = binary.copy()
    changed = False
    for x1, y1, x2, y2 in rects:
        patch = keep[y1:y2, x1:x2]
        if patch.size == 0 or int(patch.sum()) < min_overlap:
            continue
        if not patch.any():
            continue
        candidate = keep.copy()
        candidate[y1:y2, x1:x2] = 0
        if int(candidate.sum()) < int(binary.sum() * keep_ratio):
            continue  # 挖掉锥桶后几乎什么都不剩，说明这不是“吸到锥桶”，放弃
        keep = candidate
        changed = True

    if not changed:
        return binary, False
    return keep, True


def _poly_area_px(points: list[list[float]]) -> float:
    """鞋带公式，像素坐标下的多边形面积。"""
    n = len(points)
    if n < 3:
        return 0.0
    s = 0.0
    for i in range(n):
        x1, y1 = points[i]
        x2, y2 = points[(i + 1) % n]
        s += x1 * y2 - x2 * y1
    return s / 2.0


def run_inference(
    model_path: str,
    image_path: str,
    conf: float = 0.25,
    iou: float = 0.7,
    device: str = "cpu",
    imgsz: int = 640,
) -> dict[str, Any]:
    """对单张图片或目录执行推理，返回JSON格式结果"""

    model = YOLO(model_path)
    class_map = build_class_map(model.names)
    path = Path(image_path)

    if path.is_dir():
        image_files = sorted([
            p for p in path.iterdir()
            if p.suffix.lower() in (".jpg", ".jpeg", ".png", ".bmp", ".webp")
        ])
    else:
        image_files = [path]

    results_all = []
    skipped: set[str] = set()
    failed: list[str] = []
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

        # 图片损坏/无法解码时 ultralytics 返回空列表，不能让整批推理崩掉
        if not results:
            failed.append(img_file.name)
            results_all.append({
                "imagePath": str(img_file),
                "imageName": img_file.name,
                "width": 0,
                "height": 0,
                "detectionCount": 0,
                "detections": [],
                "error": "image_unreadable",
            })
            continue

        img_h, img_w = results[0].orig_shape[:2]
        detections = []

        # 锥桶抑制矩形按“整张图”算一次，供本图所有检测复用
        cone_rects: list[tuple[int, int, int, int]] = []
        try:
            orig = results[0].orig_img
            if orig is not None:
                cone_rects = _cone_suppress_rects(orig)
        except Exception as exc:  # noqa: BLE001  抑制失败不应中断推理
            print(f"[cone-suppress] skipped: {exc}", file=sys.stderr)

        if results[0].masks is not None and len(results[0].masks) > 0:
            masks = results[0].masks
            boxes = results[0].boxes

            for i in range(len(masks)):
                cls_id = int(boxes.cls[i])
                conf_val = float(boxes.conf[i])

                meta = class_map.get(cls_id)
                if meta is None:
                    # 模型输出了未在 RDD2022 体系内的类别（如旧权重的 joint/patching）
                    skipped.add(str(model.names.get(cls_id, cls_id)))
                    continue

                # 边界框 [x1, y1, x2, y2]
                xyxy = [float(v) for v in boxes.xyxy[i].cpu().numpy()]

                # 掩膜（统一到原图分辨率），再从掩膜里提外轮廓 + 孔洞
                mask_data = masks.data[i].cpu().numpy()
                if mask_data.shape != (img_h, img_w):
                    import cv2 as _cv2
                    mask_data = _cv2.resize(mask_data, (img_w, img_h), interpolation=_cv2.INTER_LINEAR)
                binary = (mask_data > 0.5).astype(np.uint8)

                # 挖掉误吸进来的锥桶底座；挖完几乎不剩就说明整块都是锥桶，直接丢弃该检测
                binary, cone_cut = suppress_cone_bases(binary, cone_rects)
                if cone_cut:
                    remain = int(binary.sum())
                    if remain < 20:
                        continue
                    ys, xs = np.nonzero(binary)
                    xyxy = [
                        float(xs.min()), float(ys.min()),
                        float(xs.max()), float(ys.max()),
                    ]

                pixel_area = int(binary.sum())
                polygons = mask_to_polygons(binary)
                if not polygons:
                    # 掩膜太小提不出轮廓时退回外接矩形，保证前端有东西可画
                    x1, y1, x2, y2 = xyxy
                    polygons = [{
                        "outer": [[x1, y1], [x2, y1], [x2, y2], [x1, y2]],
                        "holes": [],
                    }]

                detection = {
                    "classId": cls_id,
                    "classCode": meta["code"],
                    "className": meta["type"],
                    "label": meta["label"],
                    "confidence": round(conf_val, 4),
                    "bbox": xyxy,
                    "polygon": polygons[0]["outer"],   # 兼容：主轮廓
                    "polygons": polygons,              # 完整轮廓（含孔洞、多连通域）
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
        "modelClasses": {int(k): v["code"] for k, v in class_map.items()},
        "skippedClasses": sorted(skipped),
        "failedImages": failed,
        "totalImages": len(image_files),
        "totalDetections": sum(r["detectionCount"] for r in results_all),
        "elapsedSeconds": elapsed,
        "device": device,
        "imgsz": imgsz,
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
    parser.add_argument("--imgsz", type=int, default=640, help="Input image size (训练分辨率 512，推理用 640 兼顾小目标)")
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
