"""Image validation, EXIF orientation correction, storage, thumbnail generation, and cleanup."""

from __future__ import annotations

import io
import uuid
from datetime import datetime
from pathlib import Path

from fastapi import HTTPException, status
from PIL import Image, ImageOps, UnidentifiedImageError

from backend import config

Image.MAX_IMAGE_PIXELS = config.MAX_IMAGE_PIXELS

FORMAT_EXT_MIME = {
    "JPEG": (".jpg", "image/jpeg"),
    "PNG": (".png", "image/png"),
    "WEBP": (".webp", "image/webp"),
}


def validate_and_store_image(
    raw_bytes: bytes,
    original_name: str,
    inspection_date: str,
) -> dict:
    """Validate image magic bytes with Pillow, fix EXIF orientation, store original + thumbnail."""
    if not raw_bytes:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="上传图片为空文件")
    if len(raw_bytes) > config.MAX_PHOTO_SIZE_BYTES:
        max_mb = config.MAX_PHOTO_SIZE_BYTES // (1024 * 1024)
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"单张图片不能超过 {max_mb}MB",
        )

    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            w_raw, h_raw = img.size
            if w_raw <= 0 or h_raw <= 0 or (w_raw * h_raw) > config.MAX_IMAGE_PIXELS:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="图片像素尺寸过大，请压缩后再上传",
                )
            img.load()
            fmt = (img.format or "").upper()
            if fmt not in config.ALLOWED_IMAGE_FORMATS:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="仅支持 JPG、PNG 或 WebP 格式图片",
                )
            oriented = ImageOps.exif_transpose(img)
            width, height = oriented.size

            ext, mime_type = FORMAT_EXT_MIME[fmt]
            try:
                dt = datetime.strptime(inspection_date, "%Y-%m-%d")
                sub_dir = Path(f"{dt.year:04d}") / f"{dt.month:02d}"
            except ValueError:
                now = datetime.now()
                sub_dir = Path(f"{now.year:04d}") / f"{now.month:02d}"

            abs_dir = config.UPLOAD_DIR / sub_dir
            abs_dir.mkdir(parents=True, exist_ok=True)

            stem = uuid.uuid4().hex
            file_rel = sub_dir / f"{stem}{ext}"
            thumb_rel = sub_dir / f"{stem}_thumb.jpg"
            abs_file = config.UPLOAD_DIR / file_rel
            abs_thumb = config.UPLOAD_DIR / thumb_rel

            # Save oriented original (strips potentially unsafe EXIF/metadata)
            save_img = oriented
            if fmt == "JPEG":
                if save_img.mode not in ("RGB", "L"):
                    save_img = save_img.convert("RGB")
                save_img.save(abs_file, format="JPEG", quality=88, optimize=True)
            elif fmt == "PNG":
                save_img.save(abs_file, format="PNG", optimize=True)
            else:
                if save_img.mode not in ("RGB", "RGBA"):
                    save_img = save_img.convert("RGB")
                save_img.save(abs_file, format="WEBP", quality=86)

            # Generate 480px max-edge JPEG thumbnail
            thumb = oriented.copy()
            thumb.thumbnail((config.THUMB_MAX_EDGE, config.THUMB_MAX_EDGE), Image.Resampling.LANCZOS)
            if thumb.mode != "RGB":
                if thumb.mode in ("RGBA", "LA", "P"):
                    bg = Image.new("RGB", thumb.size, (255, 255, 255))
                    rgba = thumb.convert("RGBA")
                    bg.paste(rgba, mask=rgba.split()[-1])
                    thumb = bg
                else:
                    thumb = thumb.convert("RGB")
            thumb.save(abs_thumb, format="JPEG", quality=80, optimize=True)

            final_size = abs_file.stat().st_size

            safe_name = Path(original_name or f"photo{ext}").name[:120]
            return {
                "file_path": file_rel.as_posix(),
                "thumb_path": thumb_rel.as_posix(),
                "original_name": safe_name,
                "mime_type": mime_type,
                "file_size": final_size,
                "width": width,
                "height": height,
            }
    except HTTPException:
        raise
    except Image.DecompressionBombError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="图片像素尺寸超出安全上限，已拒绝处理",
        )
    except (UnidentifiedImageError, OSError, ValueError):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="无法识别图片内容，请确认上传的是有效照片",
        )


def delete_stored_files(file_path: str, thumb_path: str) -> None:
    """Safely remove stored original and thumbnail files within UPLOAD_DIR."""
    upload_root = config.UPLOAD_DIR.resolve()
    for rel in (file_path, thumb_path):
        if not rel:
            continue
        target = (upload_root / rel).resolve()
        if upload_root in target.parents and target.exists() and target.is_file():
            try:
                target.unlink()
            except OSError:
                pass


def resolve_upload_file(rel_path: str) -> Path:
    """Safely resolve an upload path and prevent path traversal."""
    upload_root = config.UPLOAD_DIR.resolve()
    target = (upload_root / rel_path).resolve()
    if upload_root not in target.parents or not target.exists() or not target.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="图片文件不存在")
    return target

