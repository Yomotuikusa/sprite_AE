'use strict';

/**
 * High-quality premultiplied-alpha image resizer and sprite sheet grid stitcher.
 * Uses only Node.js built-ins + ./imageCodec.js (zero external dependencies).
 */

const fs = require('fs');
const path = require('path');
const { decodeImageFile, encodePng } = require('./imageCodec');

/**
 * Calculate grid dimensions (columns x rows) for a given frame count.
 * If manualCols > 0, uses that column count (clamped to [1, frameCount]).
 * Otherwise chooses a near-square layout.
 */
function calculateGrid(frameCount, manualCols) {
    const n = Math.max(1, Math.floor(frameCount || 1));
    let cols;
    if (manualCols && Number(manualCols) > 0) {
        cols = Math.min(n, Math.max(1, Math.floor(Number(manualCols))));
    } else {
        cols = Math.max(1, Math.ceil(Math.sqrt(n)));
    }
    const rows = Math.ceil(n / cols);
    return { cols, rows };
}

/**
 * Parse "#RRGGBB" hex color into { r, g, b }. Defaults to black.
 */
function parseHexColor(hex) {
    if (typeof hex !== 'string') return { r: 0, g: 0, b: 0 };
    const clean = hex.trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return { r: 0, g: 0, b: 0 };
    return {
        r: parseInt(clean.slice(0, 2), 16),
        g: parseInt(clean.slice(2, 4), 16),
        b: parseInt(clean.slice(4, 6), 16)
    };
}

/**
 * Separable 2-pass premultiplied-alpha resizer:
 *   - Downscaling axis: exact area/box averaging (sharp, zero moire)
 *   - Upscaling axis: smooth bilinear interpolation
 * Operates in premultiplied alpha space so transparent edges never suffer
 * dark/light fringe artifacts.
 */
function resizeRgba(srcData, srcW, srcH, dstW, dstH) {
    if (srcW === dstW && srcH === dstH) {
        return Buffer.from(srcData);
    }

    // Pass 1: Horizontal resize (srcW x srcH -> dstW x srcH) in premultiplied Float32
    const tmp = new Float32Array(dstW * srcH * 4);
    const scaleX = srcW / dstW;

    if (scaleX >= 1) {
        // Horizontal downscale: exact box coverage
        for (let dx = 0; dx < dstW; dx++) {
            const x0 = dx * scaleX;
            const x1 = (dx + 1) * scaleX;
            const ix0 = Math.floor(x0);
            const ix1 = Math.min(srcW - 1, Math.ceil(x1) - 1);

            for (let y = 0; y < srcH; y++) {
                let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0, wSum = 0;
                const rowOff = y * srcW * 4;
                for (let sx = ix0; sx <= ix1; sx++) {
                    const overlap = Math.min(x1, sx + 1) - Math.max(x0, sx);
                    if (overlap <= 0) continue;
                    const p = rowOff + sx * 4;
                    const a = srcData[p + 3] / 255;
                    const wa = overlap * a;
                    rAcc += srcData[p] * wa;
                    gAcc += srcData[p + 1] * wa;
                    bAcc += srcData[p + 2] * wa;
                    aAcc += a * overlap;
                    wSum += overlap;
                }
                const invW = wSum > 0 ? 1 / wSum : 0;
                const out = (y * dstW + dx) * 4;
                tmp[out] = rAcc * invW;
                tmp[out + 1] = gAcc * invW;
                tmp[out + 2] = bAcc * invW;
                tmp[out + 3] = aAcc * invW;
            }
        }
    } else {
        // Horizontal upscale: bilinear
        for (let dx = 0; dx < dstW; dx++) {
            const srcX = (dx + 0.5) * scaleX - 0.5;
            const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(srcX)));
            const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
            const frac = Math.max(0, Math.min(1, srcX - x0));
            const w0 = 1 - frac;
            const w1 = frac;

            for (let y = 0; y < srcH; y++) {
                const p0 = (y * srcW + x0) * 4;
                const p1 = (y * srcW + x1) * 4;
                const a0 = srcData[p0 + 3] / 255;
                const a1 = srcData[p1 + 3] / 255;
                const out = (y * dstW + dx) * 4;
                tmp[out] = srcData[p0] * a0 * w0 + srcData[p1] * a1 * w1;
                tmp[out + 1] = srcData[p0 + 1] * a0 * w0 + srcData[p1 + 1] * a1 * w1;
                tmp[out + 2] = srcData[p0 + 2] * a0 * w0 + srcData[p1 + 2] * a1 * w1;
                tmp[out + 3] = a0 * w0 + a1 * w1;
            }
        }
    }

    // Pass 2: Vertical resize (dstW x srcH -> dstW x dstH) + un-premultiply -> Uint8 RGBA
    const dst = Buffer.allocUnsafe(dstW * dstH * 4);
    const scaleY = srcH / dstH;

    if (scaleY >= 1) {
        // Vertical downscale: exact box coverage
        for (let dy = 0; dy < dstH; dy++) {
            const y0 = dy * scaleY;
            const y1 = (dy + 1) * scaleY;
            const iy0 = Math.floor(y0);
            const iy1 = Math.min(srcH - 1, Math.ceil(y1) - 1);

            for (let x = 0; x < dstW; x++) {
                let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0, wSum = 0;
                for (let sy = iy0; sy <= iy1; sy++) {
                    const overlap = Math.min(y1, sy + 1) - Math.max(y0, sy);
                    if (overlap <= 0) continue;
                    const p = (sy * dstW + x) * 4;
                    rAcc += tmp[p] * overlap;
                    gAcc += tmp[p + 1] * overlap;
                    bAcc += tmp[p + 2] * overlap;
                    aAcc += tmp[p + 3] * overlap;
                    wSum += overlap;
                }
                const invW = wSum > 0 ? 1 / wSum : 0;
                const a = aAcc * invW;
                const out = (dy * dstW + x) * 4;
                if (a <= 1e-6) {
                    dst[out] = 0;
                    dst[out + 1] = 0;
                    dst[out + 2] = 0;
                    dst[out + 3] = 0;
                } else {
                    const invA = 1 / a;
                    dst[out] = Math.max(0, Math.min(255, Math.round(rAcc * invW * invA)));
                    dst[out + 1] = Math.max(0, Math.min(255, Math.round(gAcc * invW * invA)));
                    dst[out + 2] = Math.max(0, Math.min(255, Math.round(bAcc * invW * invA)));
                    dst[out + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
                }
            }
        }
    } else {
        // Vertical upscale: bilinear
        for (let dy = 0; dy < dstH; dy++) {
            const srcY = (dy + 0.5) * scaleY - 0.5;
            const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(srcY)));
            const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
            const frac = Math.max(0, Math.min(1, srcY - y0));
            const w0 = 1 - frac;
            const w1 = frac;

            for (let x = 0; x < dstW; x++) {
                const p0 = (y0 * dstW + x) * 4;
                const p1 = (y1 * dstW + x) * 4;
                const rP = tmp[p0] * w0 + tmp[p1] * w1;
                const gP = tmp[p0 + 1] * w0 + tmp[p1 + 1] * w1;
                const bP = tmp[p0 + 2] * w0 + tmp[p1 + 2] * w1;
                const a = tmp[p0 + 3] * w0 + tmp[p1 + 3] * w1;
                const out = (dy * dstW + x) * 4;
                if (a <= 1e-6) {
                    dst[out] = 0;
                    dst[out + 1] = 0;
                    dst[out + 2] = 0;
                    dst[out + 3] = 0;
                } else {
                    const invA = 1 / a;
                    dst[out] = Math.max(0, Math.min(255, Math.round(rP * invA)));
                    dst[out + 1] = Math.max(0, Math.min(255, Math.round(gP * invA)));
                    dst[out + 2] = Math.max(0, Math.min(255, Math.round(bP * invA)));
                    dst[out + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
                }
            }
        }
    }

    return dst;
}

/**
 * List image sequence files in a directory sorted naturally by numeric frame index.
 */
function listSortedFrameFiles(dirPath, expectedCount) {
    const entries = fs.readdirSync(dirPath).filter((name) => {
        const lower = name.toLowerCase();
        return lower.endsWith('.png') || lower.endsWith('.tif') || lower.endsWith('.tiff');
    });

    entries.sort((a, b) => {
        const na = a.match(/(\d+)(?=\.[^.]+$)/);
        const nb = b.match(/(\d+)(?=\.[^.]+$)/);
        if (na && nb) {
            const diff = parseInt(na[1], 10) - parseInt(nb[1], 10);
            if (diff !== 0) return diff;
        }
        return a.localeCompare(b);
    });

    const fullPaths = entries.map((name) => path.join(dirPath, name));
    if (expectedCount && expectedCount > 0 && fullPaths.length > expectedCount) {
        return fullPaths.slice(0, expectedCount);
    }
    return fullPaths;
}

/**
 * Resolve non-overwriting output path if overwrite === false.
 */
function resolveOutputPath(desiredPath, overwrite) {
    if (overwrite || !fs.existsSync(desiredPath)) {
        return desiredPath;
    }
    const dir = path.dirname(desiredPath);
    const ext = path.extname(desiredPath) || '.png';
    const base = path.basename(desiredPath, ext);
    for (let i = 1; i <= 9999; i++) {
        const suffix = '_' + String(i).padStart(3, '0');
        const candidate = path.join(dir, base + suffix + ext);
        if (!fs.existsSync(candidate)) {
            return candidate;
        }
    }
    return path.join(dir, base + '_' + Date.now() + ext);
}

/**
 * Stitch rendered frame files into a single PNG sprite sheet.
 *
 * @param {object} options
 * @param {string[]} options.frameFiles - Ordered paths to rendered PNG/TIFF frames
 * @param {number} options.frameWidth - Target width per sprite cell (px)
 * @param {number} options.frameHeight - Target height per sprite cell (px)
 * @param {number} [options.manualCols] - Optional fixed column count (0/null = auto)
 * @param {boolean} [options.transparent=true] - Keep transparency (RGBA) or flatten onto backgroundColor
 * @param {string} [options.backgroundColor='#000000'] - Background color when transparent === false
 * @param {string} options.outputPath - Final destination PNG file path
 * @param {boolean} [options.overwrite=true] - Overwrite existing output file or auto-increment
 * @param {function} [options.onProgress] - Optional callback(currentIndex, totalFrames)
 */
function stitchFrames(options) {
    const {
        frameFiles,
        frameWidth,
        frameHeight,
        manualCols = 0,
        transparent = true,
        backgroundColor = '#000000',
        outputPath,
        overwrite = true,
        onProgress
    } = options;

    if (!Array.isArray(frameFiles) || frameFiles.length === 0) {
        throw new Error('結合対象のフレーム画像が見つかりません。');
    }

    const fw = Math.floor(Number(frameWidth));
    const fh = Math.floor(Number(frameHeight));
    if (!Number.isFinite(fw) || fw <= 0 || !Number.isFinite(fh) || fh <= 0) {
        throw new Error('1フレームの解像度指定が不正です: ' + frameWidth + 'x' + frameHeight);
    }

    const frameCount = frameFiles.length;
    const { cols, rows } = calculateGrid(frameCount, manualCols);
    const sheetWidth = cols * fw;
    const sheetHeight = rows * fh;

    // Guard against absurd memory allocation (> 512MB RGBA buffer = ~11585x11585 -> allow up to 30000x30000 if RAM permits, cap at 1GB safety)
    const totalBytes = sheetWidth * sheetHeight * 4;
    if (totalBytes > 1024 * 1024 * 1024) {
        throw new Error(
            'スプライトシート全体のサイズが大きすぎます (' +
            sheetWidth + 'x' + sheetHeight + ' px)。1フレームの解像度を下げるか、フレーム数を減らしてください。'
        );
    }

    const bg = parseHexColor(backgroundColor);
    const sheetBuf = Buffer.alloc(totalBytes);

    if (!transparent) {
        for (let i = 0; i < totalBytes; i += 4) {
            sheetBuf[i] = bg.r;
            sheetBuf[i + 1] = bg.g;
            sheetBuf[i + 2] = bg.b;
            sheetBuf[i + 3] = 255;
        }
    }

    for (let idx = 0; idx < frameCount; idx++) {
        const decoded = decodeImageFile(frameFiles[idx]);
        const resized = resizeRgba(decoded.data, decoded.width, decoded.height, fw, fh);

        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const dstOriginX = col * fw;
        const dstOriginY = row * fh;

        if (transparent) {
            const rowBytes = fw * 4;
            for (let y = 0; y < fh; y++) {
                const srcOff = y * rowBytes;
                const dstOff = ((dstOriginY + y) * sheetWidth + dstOriginX) * 4;
                resized.copy(sheetBuf, dstOff, srcOff, srcOff + rowBytes);
            }
        } else {
            for (let y = 0; y < fh; y++) {
                const srcRow = y * fw * 4;
                const dstRow = ((dstOriginY + y) * sheetWidth + dstOriginX) * 4;
                for (let x = 0; x < fw; x++) {
                    const sp = srcRow + x * 4;
                    const dp = dstRow + x * 4;
                    const a = resized[sp + 3];
                    if (a === 255) {
                        sheetBuf[dp] = resized[sp];
                        sheetBuf[dp + 1] = resized[sp + 1];
                        sheetBuf[dp + 2] = resized[sp + 2];
                        sheetBuf[dp + 3] = 255;
                    } else if (a > 0) {
                        const alpha = a / 255;
                        const inv = 1 - alpha;
                        sheetBuf[dp] = Math.round(resized[sp] * alpha + bg.r * inv);
                        sheetBuf[dp + 1] = Math.round(resized[sp + 1] * alpha + bg.g * inv);
                        sheetBuf[dp + 2] = Math.round(resized[sp + 2] * alpha + bg.b * inv);
                        sheetBuf[dp + 3] = 255;
                    }
                    // a === 0 keeps prefilled bg color
                }
            }
        }

        if (typeof onProgress === 'function') {
            onProgress(idx + 1, frameCount);
        }
    }

    const finalPath = resolveOutputPath(outputPath, overwrite);
    const parentDir = path.dirname(finalPath);
    if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
    }

    const pngBuf = encodePng(sheetWidth, sheetHeight, sheetBuf);
    fs.writeFileSync(finalPath, pngBuf);

    return {
        outputPath: finalPath,
        frameCount,
        cols,
        rows,
        frameWidth: fw,
        frameHeight: fh,
        sheetWidth,
        sheetHeight,
        fileSizeBytes: pngBuf.length
    };
}

module.exports = {
    calculateGrid,
    parseHexColor,
    resizeRgba,
    listSortedFrameFiles,
    resolveOutputPath,
    stitchFrames
};
