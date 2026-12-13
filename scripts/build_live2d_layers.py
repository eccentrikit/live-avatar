from collections import deque
import json
import math
from pathlib import Path
from PIL import Image, ImageChops, ImageFilter, ImageStat

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "assets" / "raw"
OUT_DIR = ROOT / "public" / "avatar"
OUT_DIR.mkdir(parents=True, exist_ok=True)

PAD_TOP = 96  # Transparent headroom above crown for cat-ears & breathing room
FB_W = 1152
FB_H = 2048

POSE_FILES = {
    "idle": "fullbody_master.jpg",
    "jump": "pose_jump.jpg",
    "wave": "pose_wave.jpg",
    "wave_left": "pose_wave_left.jpg",
    "wave_both": "pose_cheer.jpg",
    "peace": "pose_peace.jpg",
    "peace_left": "pose_peace_left.jpg",
    "peace_both": "pose_peace_both.jpg",
    "thumbsup": "pose_thumbsup.jpg",
    "thumbsup_left": "pose_thumbsup_left.jpg",
    "thumbsup_both": "pose_thumbsup_both.jpg",
    "thinking": "pose_thinking.jpg",
    "thinking_left": "pose_thinking_left.jpg",
    "thinking_both": "pose_thinking_both.jpg",
    "flirty": "pose_flirty.jpg",
    "flirty_left": "pose_flirty_left.jpg",
    "flirty_both": "pose_flirty_both.jpg",
    "fierce": "pose_fierce_right.jpg",
    "fierce_left": "pose_fierce_left.jpg",
    "fierce_both": "pose_fierce.jpg",
    "shy": "pose_shy_right.jpg",
    "shy_left": "pose_shy_left.jpg",
    "shy_both": "pose_shy.jpg",
}


def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


def smoothstep(e0: float, e1: float, x: float) -> float:
    t = clamp((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def align_to_master(master_rgb: Image.Image, target_rgb: Image.Image, name: str) -> Image.Image:
    """Checks dx, dy in [-4..4] on the choker/collarbone anchor region and aligns sub-pixel shift."""
    w, h = master_rgb.size
    box = (int(w * 0.44), int(h * 0.48), int(w * 0.58), int(h * 0.54))
    ref_crop = master_rgb.crop(box)

    best_dx, best_dy, best_err = 0, 0, 1e18
    for dy in range(-4, 5):
        for dx in range(-4, 5):
            cand = target_rgb.crop((box[0] + dx, box[1] + dy, box[2] + dx, box[3] + dy))
            err = sum(ImageStat.Stat(ImageChops.difference(ref_crop, cand)).mean)
            if err < best_err:
                best_err = err
                best_dx, best_dy = dx, dy

    print(f"Aligned {name}: dx={best_dx}, dy={best_dy}, mean_diff={best_err:.2f}")
    if best_dx == 0 and best_dy == 0:
        return target_rgb

    aligned = Image.new("RGB", (w, h), (0, 255, 0))
    aligned.paste(target_rgb, (-best_dx, -best_dy))
    return aligned


def align_pose_to_fullbody(
    fb_master_rgb: Image.Image, pose_rgb: Image.Image, name: str
) -> Image.Image:
    """Aligns a full-body pose image to fullbody_master's face+eyes anchor box."""
    w, h = fb_master_rgb.size
    box = (int(w * 0.40), int(h * 0.10), int(w * 0.60), int(h * 0.24))
    ref_crop = fb_master_rgb.crop(box)

    best_dx, best_dy, best_err = 0, 0, 1e18
    for dy in range(-18, 19):
        for dx in range(-18, 19):
            cand = pose_rgb.crop((box[0] + dx, box[1] + dy, box[2] + dx, box[3] + dy))
            err = sum(ImageStat.Stat(ImageChops.difference(ref_crop, cand)).mean)
            if err < best_err:
                best_err = err
                best_dx, best_dy = dx, dy

    print(f"Aligned pose {name}: dx={best_dx}, dy={best_dy}, mean_diff={best_err:.2f}")
    if best_dx == 0 and best_dy == 0:
        return pose_rgb

    aligned = Image.new("RGB", (w, h), (0, 255, 0))
    aligned.paste(pose_rgb, (-best_dx, -best_dy))
    return aligned


def align_upper_to_fullbody(
    master_up_rgb: Image.Image, fb_master_rgb: Image.Image
) -> tuple[float, int, int]:
    """Finds exact (scale, tx, ty) mapping 864x1152 upper master onto 1152x2048 full-body master."""
    w, h = master_up_rgb.size
    best = (1e18, 0.787, 236, 24)

    for s_i in range(74, 84):
        s = s_i / 100.0
        rw, rh = int(round(w * s)), int(round(h * s))
        sub = master_up_rgb.resize((rw, rh), Image.Resampling.BILINEAR)
        bx0, by0, bx1, by1 = int(rw * 0.36), int(rh * 0.27), int(rw * 0.64), int(rh * 0.52)
        ref = sub.crop((bx0, by0, bx1, by1))
        cw, ch = ref.size
        for ty in range(8, 48, 3):
            for tx in range(214, 260, 3):
                fx0, fy0 = tx + bx0, ty + by0
                cand = fb_master_rgb.crop((fx0, fy0, fx0 + cw, fy0 + ch))
                err = sum(ImageStat.Stat(ImageChops.difference(ref, cand)).mean)
                if err < best[0]:
                    best = (err, s, tx, ty)

    _, cs, ctx, cty = best
    best_fine = (1e18, cs, ctx, cty)
    for ds in range(-10, 11):
        s = cs + ds * 0.001
        rw, rh = int(round(w * s)), int(round(h * s))
        sub = master_up_rgb.resize((rw, rh), Image.Resampling.BICUBIC)
        bx0, by0, bx1, by1 = int(rw * 0.36), int(rh * 0.27), int(rw * 0.64), int(rh * 0.52)
        ref = sub.crop((bx0, by0, bx1, by1))
        cw, ch = ref.size
        for ty in range(cty - 4, cty + 5):
            for tx in range(ctx - 4, ctx + 5):
                fx0, fy0 = tx + bx0, ty + by0
                cand = fb_master_rgb.crop((fx0, fy0, fx0 + cw, fy0 + ch))
                err = sum(ImageStat.Stat(ImageChops.difference(ref, cand)).mean)
                if err < best_fine[0]:
                    best_fine = (err, s, tx, ty)

    print(
        f"Aligned upper->fullbody: scale={best_fine[1]:.4f}, tx={best_fine[2]}, ty={best_fine[3]}, err={best_fine[0]:.2f}"
    )
    return best_fine[1], best_fine[2], best_fine[3]


def chroma_key_and_despill(rgb_img: Image.Image) -> Image.Image:
    """
    Converts #00FF00 chroma-green background to crisp anti-aliased RGBA via:
    1. Outline-preserving alpha matte (keeps dark anime lineart at high alpha) + 2x supersampled smoothing.
    2. Chroma-aware foreground un-spill & warm-skin luminance recovery inside a 7px silhouette halo.
    3. Non-destructive outer RGB bleed padding (writes RGB only where a < 28 so outlines stay untouched).
    """
    w, h = rgb_img.size
    src_px = rgb_img.load()

    # Stage 1: Outline-preserving alpha matte & silhouette halo mask
    alpha_raw = Image.new("L", (w, h), 0)
    a_px = alpha_raw.load()
    bg_seed = Image.new("L", (w, h), 0)
    b_px = bg_seed.load()

    for y in range(h):
        for x in range(w):
            r, g, b = src_px[x, y]
            g_ref = 0.50 * r + 0.50 * b
            spill = g - g_ref
            if g > 170 and (g - max(r, b)) > 88:
                a = 0
            else:
                a = int(round((1.0 - smoothstep(42.0, 134.0, spill)) * 255))
            a_px[x, y] = a
            if a < 245:
                b_px[x, y] = 255

    edge_zone = bg_seed.filter(ImageFilter.MaxFilter(size=15))
    ez_px = edge_zone.load()

    # Stage 2: Crisp 2x supersampled alpha smoothing (preserves thin dark outlines)
    alpha_2x = alpha_raw.resize((w * 2, h * 2), Image.Resampling.BICUBIC)
    alpha_2x = alpha_2x.filter(ImageFilter.GaussianBlur(radius=0.85))
    lut = [int(round(smoothstep(0.10, 0.90, i / 255.0) * 255)) for i in range(256)]
    alpha_2x = alpha_2x.point(lut)
    alpha_smooth = alpha_2x.resize((w, h), Image.Resampling.LANCZOS)
    as_px = alpha_smooth.load()

    # Stage 3: Chroma-aware foreground un-spill & warm-skin recovery
    rgba = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    px = rgba.load()

    for y in range(h):
        for x in range(w):
            r, g, b = src_px[x, y]
            a = as_px[x, y]
            if a == 0:
                px[x, y] = (0, 0, 0, 0)
                continue

            if ez_px[x, y] > 0 or g > max(r, b):
                warmth = smoothstep(4.0, 26.0, float(r - b))
                g_limit = (0.50 - 0.13 * warmth) * r + (0.50 + 0.13 * warmth) * b
                if g > g_limit:
                    excess = g - g_limit
                    ng = g_limit
                    if a >= 210:
                        boost = clamp(excess * 0.24 * warmth, 0.0, 18.0)
                        nr = clamp(r + boost, 0.0, 255.0)
                        nb = clamp(b + boost * 0.85, 0.0, 255.0)
                        ng = clamp(ng + boost * 0.35, 0.0, 255.0)
                    else:
                        af = max(0.28, a / 255.0)
                        inv = min(1.8, 1.0 / af)
                        nr = clamp(r * inv, 0.0, 255.0)
                        ng = clamp(ng * inv, 0.0, 255.0)
                        nb = clamp(b * inv, 0.0, 255.0)
                    r, g, b = int(round(nr)), int(round(ng)), int(round(nb))

            px[x, y] = (r, g, b, a)

    # Stage 4: Non-destructive outer RGB bleed padding (writes RGB only where a < 28)
    valid = bytearray(w * h)
    for y in range(h):
        row = y * w
        for x in range(w):
            if as_px[x, y] >= 75:
                valid[row + x] = 1

    offsets = ((-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1))
    for _ in range(4):
        newly_filled: list[tuple[int, int, int, int, int]] = []
        for y in range(h):
            row = y * w
            for x in range(w):
                if valid[row + x]:
                    continue
                sr = sg = sb = cnt = 0
                for dx, dy in offsets:
                    nx, ny = x + dx, y + dy
                    if 0 <= nx < w and 0 <= ny < h and valid[ny * w + nx]:
                        nr, ng, nb, _ = px[nx, ny]
                        sr += nr
                        sg += ng
                        sb += nb
                        cnt += 1
                if cnt > 0:
                    newly_filled.append((x, y, sr // cnt, sg // cnt, sb // cnt))
        for x, y, fr, fg, fb in newly_filled:
            _, _, _, a = px[x, y]
            if a < 28:
                px[x, y] = (fr, fg, fb, a)
            valid[y * w + x] = 1

    return rgba


def pad_top_rgba(img: Image.Image, pad_top: int = PAD_TOP) -> Image.Image:
    w, h = img.size
    out = Image.new("RGBA", (w, h + pad_top), (0, 0, 0, 0))
    out.paste(img, (0, pad_top))
    return out


def pad_top_l(img: Image.Image, pad_top: int = PAD_TOP) -> Image.Image:
    w, h = img.size
    out = Image.new("L", (w, h + pad_top), 0)
    out.paste(img, (0, pad_top))
    return out


def make_ellipse_mask(
    w: int, h: int, cx: float, cy: float, rx: float, ry: float, feather: float = 0.011
) -> Image.Image:
    mask = Image.new("L", (w, h), 0)
    px = mask.load()
    x0 = max(0, int((cx - rx - feather) * w))
    x1 = min(w - 1, int((cx + rx + feather) * w))
    y0 = max(0, int((cy - ry - feather) * h))
    y1 = min(h - 1, int((cy + ry + feather) * h))
    edge = feather / max(rx, ry)
    for y in range(y0, y1 + 1):
        ny = (y / h - cy) / ry
        for x in range(x0, x1 + 1):
            nx = (x / w - cx) / rx
            d = math.sqrt(nx * nx + ny * ny)
            if d <= 1.0 - edge:
                px[x, y] = 255
            elif d < 1.0 + edge:
                t = (d - (1.0 - edge)) / (2.0 * edge)
                px[x, y] = int(round((1.0 - smoothstep(0.0, 1.0, t)) * 255))
    return mask


def build_upper_face_and_eyes(
    master_rgb: Image.Image, sclera_rgb: Image.Image, wide_rgb: Image.Image
) -> tuple[Image.Image, Image.Image, Image.Image, Image.Image]:
    """
    Extracts upper-body facial base (clean blank sclera + crisp skin) plus:
    1. Strictly interior-flood-filled eye_mask (zero leak onto upper-eyelid crease above black lash).
    2. Complete, unclipped full-oval iris_left & iris_right from wide_rgb so looking down never exposes a cut-off top.
    """
    w, h = master_rgb.size
    face_patch = master_rgb.convert("RGBA")
    cb_px = face_patch.load()
    m_px = master_rgb.load()
    s_px = sclera_rgb.load()
    w_px = wide_rgb.load()

    eye_mask = Image.new("L", (w, h), 0)
    mask_px = eye_mask.load()

    # Exact measured unclipped iris oval centers & radii in wide_eyes.jpg (864x1152)
    eye_boxes = [
        ("left", 0.355, 0.312, 0.450, 0.354, 0.4040, 0.3338, 0.0252, 0.0165),
        ("right", 0.530, 0.292, 0.625, 0.336, 0.5732, 0.3147, 0.0246, 0.0170),
    ]

    iris_left = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    iris_right = Image.new("RGBA", (w, h), (0, 0, 0, 0))

    for side, x0f, y0f, x1f, y1f, icx, icy, irx, iry in eye_boxes:
        x0, y0, x1, y1 = int(x0f * w), int(y0f * h), int(x1f * w), int(y1f * h)

        # Pass A: Blend sclera_only into face_patch and collect interior sclera candidates for flood-fill
        candidates: dict[tuple[int, int], int] = {}
        for y in range(y0, y1 + 1):
            v = y / h
            for x in range(x0, x1 + 1):
                u = x / w
                mr, mg, mb = m_px[x, y]
                sr, sg, sb = s_px[x, y]

                s_lum = 0.299 * sr + 0.587 * sg + 0.114 * sb
                diff = max(abs(mr - sr), abs(mg - sg), abs(mb - sb))

                is_sclera_pixel = s_lum > 82 and (sr - sb) < 42
                d_eye = math.sqrt(((u - icx) / (irx * 1.95)) ** 2 + ((v - icy) / (iry * 1.35)) ** 2)
                if d_eye < 1.05:
                    blend_w = 1.0 - smoothstep(0.85, 1.05, d_eye)
                    if is_sclera_pixel or diff > 22:
                        _, _, _, orig_a = cb_px[x, y]
                        nr = int(round(mr * (1 - blend_w) + sr * blend_w))
                        ng = int(round(mg * (1 - blend_w) + sg * blend_w))
                        nb = int(round(mb * (1 - blend_w) + sb * blend_w))
                        cb_px[x, y] = (nr, ng, nb, orig_a)

                if is_sclera_pixel and d_eye < 0.96:
                    m_strength = smoothstep(82.0, 122.0, s_lum)
                    candidates[(x, y)] = int(round(m_strength * 255))

        # 4-connected BFS flood-fill from interior sclera seed keeps eye_mask strictly inside the lashes
        seed = (int(round(icx * w)), int(round(icy * h)))
        if seed in candidates:
            q = deque([seed])
            visited = {seed}
            while q:
                cx_i, cy_i = q.popleft()
                mask_px[cx_i, cy_i] = max(mask_px[cx_i, cy_i], candidates[(cx_i, cy_i)])
                for dx_i, dy_i in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                    nxt = (cx_i + dx_i, cy_i + dy_i)
                    if nxt not in visited and nxt in candidates:
                        visited.add(nxt)
                        q.append(nxt)

        # Pass B: Extract complete unclipped full-oval iris from wide_rgb
        iris_img = wide_rgb.convert("RGBA")
        iris_alpha = Image.new("L", (w, h), 0)
        ia_px = iris_alpha.load()

        for y in range(y0 - 12, y1 + 12):
            if y < 0 or y >= h:
                continue
            v = y / h
            for x in range(x0 - 12, x1 + 12):
                if x < 0 or x >= w:
                    continue
                u = x / w
                d_oval = math.sqrt(((u - icx) / irx) ** 2 + ((v - icy) / iry) ** 2)
                if d_oval >= 1.12:
                    continue
                if d_oval <= 0.80:
                    ia_px[x, y] = 255
                else:
                    wr, wg, wb = w_px[x, y]
                    if wr > 190 and wg > 182 and wb > 182 and (wr - max(wg, wb)) < 22:
                        continue
                    oval_a = 1.0 - smoothstep(0.88, 1.06, d_oval)
                    ia_px[x, y] = int(round(oval_a * 255))

        iris_alpha = iris_alpha.filter(ImageFilter.GaussianBlur(radius=0.5))
        iris_img.putalpha(iris_alpha)
        if side == "left":
            iris_left = iris_img
        else:
            iris_right = iris_img

    # Soft mask around BOTH eye apertures + nose/mouth interior (leaves bangs & hair untouched!)
    face_mask = Image.new("L", (w, h), 0)
    fm_px = face_mask.load()
    for y in range(int(0.270 * h), int(0.455 * h)):
        v = y / h
        for x in range(int(0.340 * w), int(0.650 * w)):
            u = x / w
            # Wide elliptical core covering both left/right sclera & outer eye corners cleanly
            d = math.sqrt(((u - 0.495) / 0.148) ** 2 + ((v - 0.340) / 0.096) ** 2)
            if d < 1.0:
                w_m = 1.0 - smoothstep(0.76, 1.0, d)
                # Protect upper-left forehead bangs
                if u < 0.49:
                    w_m *= smoothstep(0.288, 0.305, v)
                fm_px[x, y] = int(round(w_m * 255))

    face_mask = face_mask.filter(ImageFilter.GaussianBlur(radius=2.0))
    face_patch.putalpha(face_mask)

    eye_mask = eye_mask.filter(ImageFilter.GaussianBlur(radius=0.7))
    return face_patch, eye_mask, iris_left, iris_right


def extract_patch(
    src_rgb: Image.Image, cx: float, cy: float, rx: float, ry: float, feather: float = 0.011
) -> Image.Image:
    w, h = src_rgb.size
    out = src_rgb.convert("RGBA")
    mask = make_ellipse_mask(w, h, cx, cy, rx, ry, feather=feather)
    out.putalpha(mask)
    return out


def extract_fierce_brows_patch(src_rgb: Image.Image) -> Image.Image:
    """Extract tilted left/right fierce brows plus glabella furrow while staying above upper eyelashes."""
    w, h = src_rgb.size
    mask = Image.new("L", (w, h), 0)
    mpx = mask.load()

    lobes = (
        (0.418, 0.3005, 0.058, 0.0155, 0.16),
        (0.486, 0.301, 0.038, 0.0150, 0.0),
        (0.562, 0.281, 0.072, 0.0170, -0.305),
    )

    y0 = max(0, int(0.24 * h))
    y1 = min(h, int(0.33 * h) + 1)
    x0 = max(0, int(0.34 * w))
    x1 = min(w, int(0.65 * w) + 1)

    for y in range(y0, y1):
        v = y / h
        for x in range(x0, x1):
            u = x / w
            best = 0.0
            for cx, cy, rx, ry, slope in lobes:
                du = u - cx
                dv = v - (cy + du * slope)
                d = math.sqrt((du / rx) ** 2 + (dv / ry) ** 2)
                if d < 1.0:
                    w_lobe = 1.0 - smoothstep(0.74, 1.0, d)
                    if w_lobe > best:
                        best = w_lobe

            if best <= 0.0:
                continue

            if u < 0.442:
                best *= 1.0 - smoothstep(0.3145, 0.3180, v)
            if u > 0.562:
                best *= 1.0 - smoothstep(0.2905, 0.2940, v)

            if best > 0.0:
                mpx[x, y] = int(round(best * 255))

    mask = mask.filter(ImageFilter.GaussianBlur(radius=1.5))
    out = src_rgb.convert("RGBA")
    out.putalpha(mask)
    return out


def extract_eye_patch(
    master_rgb: Image.Image, src_rgb: Image.Image, side: str, include_brow: bool = False
) -> Image.Image:
    """Extract full-coverage eye expression patch driven by pixel diffs against master."""
    w, h = src_rgb.size
    m_px = master_rgb.load()
    s_px = src_rgb.load()

    if side == "left":
        u0, u1 = 0.320, 0.468
        v_bottom = 0.363
        cx, cy, rx, ry, slope = 0.394, 0.331, 0.056, 0.024, -0.10

        def v_top_limit(u: float) -> float:
            return 0.270 if include_brow else (0.304 + 0.04 * (u - 0.380))

        def in_side_midline(u: float) -> bool:
            return u <= 0.474
    else:
        u0, u1 = 0.502, 0.656
        v_bottom = 0.344
        cx, cy, rx, ry, slope = 0.578, 0.311, 0.065, 0.024, -0.18

        def v_top_limit(u: float) -> float:
            return 0.246 if include_brow else (0.286 - 0.24 * (u - 0.560))

        def in_side_midline(u: float) -> bool:
            return u >= 0.496

    mask = Image.new("L", (w, h), 0)
    mpx = mask.load()

    x0 = max(0, int(u0 * w))
    x1 = min(w - 1, int(u1 * w))
    y0 = max(0, int((0.270 if include_brow and side == "left" else 0.246 if include_brow else 0.275) * h))
    y1 = min(h - 1, int(v_bottom * h))

    for y in range(y0, y1 + 1):
        v = y / h
        for x in range(x0, x1 + 1):
            u = x / w
            if v < v_top_limit(u) or v > v_bottom or not in_side_midline(u):
                continue
            mr, mg, mb = m_px[x, y]
            sr, sg, sb = s_px[x, y]
            diff = max(abs(mr - sr), abs(mg - sg), abs(mb - sb))
            du = u - cx
            dv = v - (cy + du * slope)
            d = math.sqrt((du / rx) ** 2 + (dv / ry) ** 2)
            if diff > 22 or d <= 1.0:
                mpx[x, y] = 255

    mask = mask.filter(ImageFilter.MaxFilter(size=13))
    mpx = mask.load()

    gx0 = max(0, x0 - 10)
    gx1 = min(w - 1, x1 + 10)
    gy0 = max(0, y0 - 10)
    gy1 = min(h - 1, y1 + 10)
    for y in range(gy0, gy1 + 1):
        v = y / h
        for x in range(gx0, gx1 + 1):
            u = x / w
            if (not include_brow and v < v_top_limit(u)) or v > v_bottom or not in_side_midline(u):
                mpx[x, y] = 0

    mask = mask.filter(ImageFilter.GaussianBlur(radius=3.5))
    out = src_rgb.convert("RGBA")
    out.putalpha(mask)
    return out


def place_upper_rgba_on_fullbody(
    img_up: Image.Image, scale: float, tx: int, ty: int
) -> Image.Image:
    """Places an 864x1152 RGBA layer cleanly into 1152x2048 full-body space without RGB/alpha black fringes."""
    w, h = img_up.size
    rw, rh = int(round(w * scale)), int(round(h * scale))
    rgb_resized = img_up.convert("RGB").resize((rw, rh), Image.Resampling.LANCZOS)
    a_resized = img_up.getchannel("A").resize((rw, rh), Image.Resampling.LANCZOS)
    rgba_resized = rgb_resized.convert("RGBA")
    rgba_resized.putalpha(a_resized)

    out = Image.new("RGBA", (FB_W, FB_H), (0, 0, 0, 0))
    out.paste(rgba_resized, (tx, ty))
    return out


def place_upper_l_on_fullbody(
    img_up: Image.Image, scale: float, tx: int, ty: int
) -> Image.Image:
    """Places an 864x1152 L-mode mask cleanly into 1152x2048 full-body space."""
    w, h = img_up.size
    rw, rh = int(round(w * scale)), int(round(h * scale))
    resized = img_up.resize((rw, rh), Image.Resampling.LANCZOS)
    out = Image.new("L", (FB_W, FB_H), 0)
    out.paste(resized, (tx, ty))
    return out


def extract_fullbody_neon_glow(pose_rgba: Image.Image) -> Image.Image:
    w, h = pose_rgba.size
    px = pose_rgba.load()
    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    gpx = glow.load()

    for y in range(h):
        v = y / h
        for x in range(w):
            u = x / w
            r, g, b, a = px[x, y]
            if a < 128:
                continue
            in_face_skin = (0.395 < u < 0.605) and (0.115 < v < 0.228)
            if in_face_skin:
                continue
            redness = r - max(g, b)
            if r > 150 and redness > 72:
                intensity = clamp((redness - 72) / 110.0, 0.0, 1.0)
                gpx[x, y] = (255, int(g * 0.6), int(b * 0.6), int(round(intensity * 255)))

    bloom = glow.filter(ImageFilter.GaussianBlur(radius=4.5))
    return Image.alpha_composite(bloom, glow)


def extract_fullbody_accent_mask(
    pose_rgba: Image.Image, pad_top: int = 0
) -> Image.Image:
    w, h = pose_rgba.size
    unpad_h = max(1, h - pad_top)
    px = pose_rgba.load()
    mask = Image.new("L", (w, h), 0)
    mpx = mask.load()

    # Precompute bright peach skin map (protects face, collarbone, cleavage, arms, hands, thighs)
    skin_map = bytearray(w * h)
    for y in range(h):
        row = y * w
        for x in range(w):
            r, g, b, a = px[x, y]
            if a > 128 and r > 165 and g > 105 and b > 82 and g > b + 6 and 12 < (r - b) < 92:
                skin_map[row + x] = 1

    def near_bright_skin(cx: int, cy: int, radius: int) -> bool:
        y0 = max(0, cy - radius)
        y1 = min(h - 1, cy + radius)
        x0 = max(0, cx - radius)
        x1 = min(w - 1, cx + radius)
        for yy in range(y0, y1 + 1, 2):
            row = yy * w
            for xx in range(x0, x1 + 1, 2):
                if skin_map[row + xx]:
                    return True
        return False

    for y in range(h):
        v = (y - pad_top) / unpad_h
        for x in range(w):
            u = x / w
            r, g, b, a = px[x, y]
            if a < 64:
                continue

            max_gb = max(g, b)
            redness = r - max_gb
            if redness < 32 or r < 68:
                continue

            in_face_skin = (0.395 < u < 0.605) and (0.105 < v < 0.232)
            if in_face_skin:
                continue

            # Protect neck skin around choker; allow only vivid choker LED core
            in_neck_box = (0.435 < u < 0.565) and (0.222 <= v <= 0.268)
            in_choker_led = (0.455 < u < 0.545) and (0.232 < v < 0.252) and redness > 105
            if in_neck_box and not in_choker_led:
                continue

            in_hair_streak_zone = (0.33 < u < 0.445 or 0.555 < u < 0.675) and (0.18 < v < 0.34)
            if in_hair_streak_zone and redness < 72 and near_bright_skin(x, y, 6):
                continue

            if not in_hair_streak_zone and not in_choker_led:
                if near_bright_skin(x, y, 12) and redness < 118:
                    continue

            strength = clamp((redness - 32) / 68.0, 0.0, 1.0)
            mpx[x, y] = int(round(strength * 255))

    return mask.filter(ImageFilter.GaussianBlur(radius=1.2))


def detect_chest_apex(padded_pose: Image.Image) -> tuple[float, float]:
    """Detects normalized (u, v) sweetheart neckline V-apex on any padded full-body pose."""
    w, h = padded_pose.size
    px = padded_pose.load()
    best_u, best_v = 0.506, 0.362
    best_found = False

    for u_i in range(470, 556, 3):
        u = u_i / 1000.0
        x = min(w - 1, max(0, int(round(u * w))))
        for y in range(int(0.310 * h), int(0.390 * h)):
            r, g, b, a = px[x, y]
            if a < 128:
                continue
            lum = 0.299 * r + 0.587 * g + 0.114 * b
            is_skin = r > 155 and g > 95 and b > 75 and g > b + 5 and (r - max(g, b)) < 45
            if not is_skin and lum < 75:
                v = y / h
                if not best_found or v > best_v:
                    best_u, best_v = u, v
                    best_found = True
                break

    return best_u, best_v


def build_chest_weight_map(
    pose_id: str,
    padded_pose: Image.Image,
    idle_ref: Image.Image,
    idle_apex: tuple[float, float],
) -> Image.Image:
    """
    Generates an ArtMesh chest deformation RGB weight map (288x536):
      - R (chestW): whole-chest plateau anchored above collarbone & below underbust,
                    with automatic foreground arm/hand occlusion suppression per pose
      - G (wL):     left-vs-right cup balance centered at each pose's neckline apex
      - B (hang):   pendulum hang weight from upper chest swell to lower underbust
    """
    w, h = padded_pose.size
    u_apex, v_apex = idle_apex if pose_id == "idle" else detect_chest_apex(padded_pose)
    mw, mh = w // 4, h // 4

    # Automatic foreground arm/hand occluder detection vs aligned idle chest
    occ_small = Image.new("L", (mw, mh), 0)
    if pose_id != "idle":
        occ_full = Image.new("L", (w, h), 0)
        of_px = occ_full.load()
        p_px = padded_pose.load()
        i_px = idle_ref.load()
        dx_shift = int(round((u_apex - idle_apex[0]) * w))
        for y in range(int(0.28 * h), int(0.48 * h)):
            for x in range(int(0.28 * w), int(0.70 * w)):
                r1, g1, b1, a1 = p_px[x, y]
                if a1 < 64:
                    continue
                ix = min(w - 1, max(0, x - dx_shift))
                r2, g2, b2, _ = i_px[ix, y]
                lum1 = 0.299 * r1 + 0.587 * g1 + 0.114 * b1
                lum2 = 0.299 * r2 + 0.587 * g2 + 0.114 * b2
                if max(abs(r1 - r2), abs(g1 - g2), abs(b1 - b2)) > 48 or abs(lum1 - lum2) > 38:
                    of_px[x, y] = 255
        occ_full = occ_full.filter(ImageFilter.MaxFilter(size=11)).filter(ImageFilter.GaussianBlur(radius=16))
        occ_small = occ_full.resize((mw, mh), Image.Resampling.BILINEAR)

    os_px = occ_small.load()
    weight_rgb = Image.new("RGB", (mw, mh), (0, 0, 0))
    wm_px = weight_rgb.load()

    for my in range(mh):
        v = (my + 0.5) / mh
        top_w = smoothstep(v_apex - 0.058, v_apex - 0.018, v)
        bot_w = 1.0 - smoothstep(v_apex + 0.050, v_apex + 0.090, v)
        v_w = top_w * bot_w
        hang_u8 = int(round(clamp(smoothstep(v_apex - 0.035, v_apex + 0.048, v), 0.0, 1.0) * 255))
        for mx in range(mw):
            u = (mx + 0.5) / mw
            wl_u8 = int(round(clamp(smoothstep(u_apex + 0.036, u_apex - 0.036, u), 0.0, 1.0) * 255))
            left_w = smoothstep(u_apex - 0.168, u_apex - 0.116, u)
            right_w = 1.0 - smoothstep(u_apex + 0.082, u_apex + 0.132, u)
            occ_val = os_px[mx, my] / 255.0
            chest_w = clamp(v_w * left_w * right_w * (1.0 - 0.94 * occ_val), 0.0, 1.0)
            wm_px[mx, my] = (int(round(chest_w * 255)), wl_u8, hang_u8)

    return weight_rgb


def main() -> None:
    master_up_rgb = Image.open(RAW_DIR / "master.jpg").convert("RGB")
    sclera_rgb = align_to_master(master_up_rgb, Image.open(RAW_DIR / "sclera_only.jpg").convert("RGB"), "sclera_only")
    blink_rgb = align_to_master(master_up_rgb, Image.open(RAW_DIR / "blink.jpg").convert("RGB"), "blink")
    smug_rgb = align_to_master(master_up_rgb, Image.open(RAW_DIR / "smug_eyes.jpg").convert("RGB"), "smug_eyes")
    wide_rgb = align_to_master(master_up_rgb, Image.open(RAW_DIR / "wide_eyes.jpg").convert("RGB"), "wide_eyes")
    happy_rgb = align_to_master(master_up_rgb, Image.open(RAW_DIR / "happy.jpg").convert("RGB"), "happy")
    mouth_small_rgb = align_to_master(master_up_rgb, Image.open(RAW_DIR / "mouth_small.jpg").convert("RGB"), "mouth_small")
    mouth_open_rgb = align_to_master(master_up_rgb, Image.open(RAW_DIR / "mouth_open.jpg").convert("RGB"), "mouth_open")
    mouth_round_rgb = align_to_master(master_up_rgb, Image.open(RAW_DIR / "mouth_round.jpg").convert("RGB"), "mouth_round")
    mouth_frown_rgb = align_to_master(master_up_rgb, Image.open(RAW_DIR / "mouth_frown.jpg").convert("RGB"), "mouth_frown")

    fb_master_rgb = Image.open(RAW_DIR / POSE_FILES["idle"]).convert("RGB")
    if fb_master_rgb.size != (FB_W, FB_H):
        fb_master_rgb = fb_master_rgb.resize((FB_W, FB_H), Image.Resampling.LANCZOS)

    scale, tx, ty = align_upper_to_fullbody(master_up_rgb, fb_master_rgb)
    orig_w, orig_h = master_up_rgb.size
    out_w, out_h = FB_W, FB_H + PAD_TOP

    # 1. Build crisp upper-body face patch & facial expression overlays, then place into full-body canvas
    face_patch_up, eye_mask_up, iris_left_up, iris_right_up = build_upper_face_and_eyes(
        master_up_rgb, sclera_rgb, wide_rgb
    )
    face_patch_fb = place_upper_rgba_on_fullbody(face_patch_up, scale, tx, ty)

    eye_mask_fb = place_upper_l_on_fullbody(eye_mask_up, scale, tx, ty)
    iris_left_fb = place_upper_rgba_on_fullbody(iris_left_up, scale, tx, ty)
    iris_right_fb = place_upper_rgba_on_fullbody(iris_right_up, scale, tx, ty)

    eyes_blink_left_fb = place_upper_rgba_on_fullbody(
        extract_eye_patch(master_up_rgb, blink_rgb, "left", include_brow=False), scale, tx, ty
    )
    eyes_blink_right_fb = place_upper_rgba_on_fullbody(
        extract_eye_patch(master_up_rgb, blink_rgb, "right", include_brow=False), scale, tx, ty
    )
    eyes_smug_left_fb = place_upper_rgba_on_fullbody(
        extract_eye_patch(master_up_rgb, smug_rgb, "left", include_brow=False), scale, tx, ty
    )
    eyes_smug_right_fb = place_upper_rgba_on_fullbody(
        extract_eye_patch(master_up_rgb, smug_rgb, "right", include_brow=False), scale, tx, ty
    )
    eyes_wide_left_fb = place_upper_rgba_on_fullbody(
        extract_eye_patch(master_up_rgb, wide_rgb, "left", include_brow=True), scale, tx, ty
    )
    eyes_wide_right_fb = place_upper_rgba_on_fullbody(
        extract_eye_patch(master_up_rgb, wide_rgb, "right", include_brow=True), scale, tx, ty
    )
    eyes_happy_left_fb = place_upper_rgba_on_fullbody(
        extract_eye_patch(master_up_rgb, happy_rgb, "left", include_brow=True), scale, tx, ty
    )
    eyes_happy_right_fb = place_upper_rgba_on_fullbody(
        extract_eye_patch(master_up_rgb, happy_rgb, "right", include_brow=True), scale, tx, ty
    )

    brows_fierce_fb = place_upper_rgba_on_fullbody(extract_fierce_brows_patch(mouth_frown_rgb), scale, tx, ty)

    mouth_small_fb = place_upper_rgba_on_fullbody(extract_patch(mouth_small_rgb, 0.511, 0.427, 0.060, 0.025), scale, tx, ty)
    mouth_open_fb = place_upper_rgba_on_fullbody(extract_patch(mouth_open_rgb, 0.508, 0.436, 0.070, 0.036), scale, tx, ty)
    mouth_round_fb = place_upper_rgba_on_fullbody(extract_patch(mouth_round_rgb, 0.511, 0.427, 0.060, 0.026), scale, tx, ty)
    mouth_happy_fb = place_upper_rgba_on_fullbody(extract_patch(happy_rgb, 0.508, 0.436, 0.070, 0.036), scale, tx, ty)
    mouth_frown_fb = place_upper_rgba_on_fullbody(extract_patch(mouth_frown_rgb, 0.511, 0.427, 0.060, 0.025), scale, tx, ty)

    # 2. Save untouched full-body poses & generate automatic ArtMesh chest weight maps
    for stale_glob in ("pose_*_bust*.png", "pose_*_fg*.png", "pose_cheer*.png"):
        for stale in OUT_DIR.glob(stale_glob):
            stale.unlink()

    idle_padded_ref: Image.Image | None = None
    idle_apex: tuple[float, float] = (0.506, 0.362)
    for pose_id, filename in POSE_FILES.items():
        raw_pose = Image.open(RAW_DIR / filename).convert("RGB")
        was_upscaled = raw_pose.size[0] < FB_W
        if raw_pose.size != (FB_W, FB_H):
            raw_pose = raw_pose.resize((FB_W, FB_H), Image.Resampling.LANCZOS)
        if pose_id != "idle":
            raw_pose = align_pose_to_fullbody(fb_master_rgb, raw_pose, pose_id)

        pose_rgba = chroma_key_and_despill(raw_pose)
        if was_upscaled:
            rgb_sharp = pose_rgba.convert("RGB").filter(
                ImageFilter.UnsharpMask(radius=1.1, percent=75, threshold=4)
            )
            a_orig = pose_rgba.getchannel("A")
            pose_rgba = rgb_sharp.convert("RGBA")
            pose_rgba.putalpha(a_orig)
        pose_rgba = Image.alpha_composite(pose_rgba, face_patch_fb)
        padded_pose = pad_top_rgba(pose_rgba)
        if pose_id == "idle":
            idle_padded_ref = padded_pose
            idle_apex = detect_chest_apex(padded_pose)
        assert idle_padded_ref is not None

        chest_weight = build_chest_weight_map(pose_id, padded_pose, idle_padded_ref, idle_apex)
        pose_glow = extract_fullbody_neon_glow(padded_pose)
        pose_accent = extract_fullbody_accent_mask(padded_pose, pad_top=PAD_TOP)

        padded_pose.save(OUT_DIR / f"pose_{pose_id}.png", optimize=True, compress_level=6)
        pose_glow.save(OUT_DIR / f"pose_{pose_id}_glow.png", optimize=True, compress_level=6)
        pose_accent.save(OUT_DIR / f"pose_{pose_id}_accent.png", optimize=True, compress_level=6)
        chest_weight.save(OUT_DIR / f"pose_{pose_id}_chest_weight.png", optimize=True, compress_level=6)

        if pose_id == "idle":
            padded_pose.save(OUT_DIR / "character_base.png", optimize=True, compress_level=6)
            pose_glow.save(OUT_DIR / "neon_glow.png", optimize=True, compress_level=6)
            pose_accent.save(OUT_DIR / "accent_mask.png", optimize=True, compress_level=6)

    # 3. Save shared facial overlay layers
    pad_top_rgba(iris_left_fb).save(OUT_DIR / "iris_left.png")
    pad_top_rgba(iris_right_fb).save(OUT_DIR / "iris_right.png")
    pad_top_l(eye_mask_fb).save(OUT_DIR / "eye_mask.png")

    pad_top_rgba(eyes_blink_left_fb).save(OUT_DIR / "eyes_blink_left.png")
    pad_top_rgba(eyes_blink_right_fb).save(OUT_DIR / "eyes_blink_right.png")
    pad_top_rgba(eyes_smug_left_fb).save(OUT_DIR / "eyes_smug_left.png")
    pad_top_rgba(eyes_smug_right_fb).save(OUT_DIR / "eyes_smug_right.png")
    pad_top_rgba(eyes_wide_left_fb).save(OUT_DIR / "eyes_wide_left.png")
    pad_top_rgba(eyes_wide_right_fb).save(OUT_DIR / "eyes_wide_right.png")
    pad_top_rgba(eyes_happy_left_fb).save(OUT_DIR / "eyes_happy_left.png")
    pad_top_rgba(eyes_happy_right_fb).save(OUT_DIR / "eyes_happy_right.png")
    pad_top_rgba(brows_fierce_fb).save(OUT_DIR / "brows_fierce.png")

    pad_top_rgba(mouth_small_fb).save(OUT_DIR / "mouth_small.png")
    pad_top_rgba(mouth_open_fb).save(OUT_DIR / "mouth_open.png")
    pad_top_rgba(mouth_round_fb).save(OUT_DIR / "mouth_round.png")
    pad_top_rgba(mouth_happy_fb).save(OUT_DIR / "mouth_happy.png")
    pad_top_rgba(mouth_frown_fb).save(OUT_DIR / "mouth_frown.png")

    def map_fb_x(u_up: float) -> float:
        return round((tx + u_up * orig_w * scale) / out_w, 4)

    def map_fb_y(v_up: float) -> float:
        return round((ty + v_up * orig_h * scale + PAD_TOP) / out_h, 4)

    def map_fb_rx(rx_up: float) -> float:
        return round((rx_up * orig_w * scale) / out_w, 4)

    def map_fb_ry(ry_up: float) -> float:
        return round((ry_up * orig_h * scale) / out_h, 4)

    def map_full_y(v_fb: float) -> float:
        return round((v_fb * FB_H + PAD_TOP) / out_h, 4)

    rig_config = {
        "width": out_w,
        "height": out_h,
        "aspect": round(out_w / out_h, 5),
        "faceScale": round((scale * orig_w) / out_w, 4),
        "landmarks": {
            "crownTop": {"x": map_fb_x(0.480), "y": map_fb_y(0.068)},
            "headCenter": {"x": map_fb_x(0.498), "y": map_fb_y(0.325)},
            "neckPivot": {"x": map_fb_x(0.514), "y": map_fb_y(0.500)},
            "hipPivot": {"x": 0.500, "y": map_full_y(0.540)},
            "bustLeft": {"x": map_fb_x(0.425), "y": map_fb_y(0.756)},
            "bustRight": {"x": map_fb_x(0.560), "y": map_fb_y(0.745)},
            "leftEye": {
                "x": map_fb_x(0.404),
                "y": map_fb_y(0.3335),
                "rx": map_fb_rx(0.045),
                "ry": map_fb_ry(0.022),
            },
            "rightEye": {
                "x": map_fb_x(0.574),
                "y": map_fb_y(0.3145),
                "rx": map_fb_rx(0.045),
                "ry": map_fb_ry(0.022),
            },
            "leftBrow": {
                "x": map_fb_x(0.405),
                "y": map_fb_y(0.288),
                "rx": map_fb_rx(0.045),
                "ry": map_fb_ry(0.020),
            },
            "rightBrow": {
                "x": map_fb_x(0.570),
                "y": map_fb_y(0.268),
                "rx": map_fb_rx(0.055),
                "ry": map_fb_ry(0.022),
            },
            "blushLeft": {"x": map_fb_x(0.386), "y": map_fb_y(0.376)},
            "blushRight": {"x": map_fb_x(0.594), "y": map_fb_y(0.360)},
            "mouth": {
                "x": map_fb_x(0.509),
                "y": map_fb_y(0.427),
                "rx": map_fb_rx(0.048),
                "ry": map_fb_ry(0.024),
            },
            "earpiece": {"x": map_fb_x(0.680), "y": map_fb_y(0.330)},
        },
    }

    with open(OUT_DIR / "rig-config.json", "w", encoding="utf-8") as f:
        json.dump(rig_config, f, indent=2)

    print(f"Extracted full-body 6-pose Live2D layers to {OUT_DIR} ({out_w}x{out_h})")


if __name__ == "__main__":
    main()
