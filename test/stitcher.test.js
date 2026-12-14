'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const codec = require('../client/core/imageCodec');
const stitcher = require('../client/core/stitcher');

// ============================================================================
// Helpers to synthesize test TIFFs (Uncompressed, PackBits, Deflate+Predictor, LZW)
// ============================================================================
function buildTestTiff({ width, height, rgba, bitsPerSample = 8, littleEndian = true, compression = 1, predictor = 1, extraSamples = 2 }) {
    const samplesPerPixel = 4;
    const bytesPerSample = bitsPerSample / 8;

    // Build raw sample bytes
    const raw = Buffer.alloc(width * height * samplesPerPixel * bytesPerSample);
    for (let i = 0; i < width * height; i++) {
        for (let c = 0; c < 4; c++) {
            const v8 = rgba[i * 4 + c];
            const off = (i * 4 + c) * bytesPerSample;
            if (bitsPerSample === 8) {
                raw[off] = v8;
            } else {
                const v16 = Math.round((v8 / 255) * 65535);
                if (littleEndian) raw.writeUInt16LE(v16, off);
                else raw.writeUInt16BE(v16, off);
            }
        }
    }

    // Apply forward horizontal differencing predictor if predictor === 2
    if (predictor === 2 && bitsPerSample === 8) {
        const stride = width * 4;
        for (let y = 0; y < height; y++) {
            const rowStart = y * stride;
            for (let x = stride - 1; x >= 4; x--) {
                raw[rowStart + x] = (raw[rowStart + x] - raw[rowStart + x - 4]) & 0xFF;
            }
        }
    }

    let stripData;
    if (compression === 1) {
        stripData = raw;
    } else if (compression === 8) {
        stripData = zlib.deflateSync(raw);
    } else if (compression === 32773) {
        // Simple PackBits literal encoder (chunks of <= 128 bytes)
        const parts = [];
        for (let i = 0; i < raw.length; i += 128) {
            const chunk = raw.subarray(i, Math.min(raw.length, i + 128));
            parts.push(Buffer.from([chunk.length - 1]), chunk);
        }
        stripData = Buffer.concat(parts);
    } else if (compression === 5) {
        // Minimal valid TIFF LZW encoder (MSB-first, early change)
        stripData = encodeTiffLzw(raw);
    } else {
        throw new Error('Unsupported test compression: ' + compression);
    }

    const headerSize = 8;
    const numEntries = 12;
    const ifdOffset = headerSize;
    const ifdSize = 2 + numEntries * 12 + 4;
    const bpsOffset = ifdOffset + ifdSize;
    const stripOffset = bpsOffset + 8;
    const totalSize = stripOffset + stripData.length;

    const buf = Buffer.alloc(totalSize);
    buf.write(littleEndian ? 'II' : 'MM', 0, 2, 'ascii');
    const w16 = (v, o) => littleEndian ? buf.writeUInt16LE(v, o) : buf.writeUInt16BE(v, o);
    const w32 = (v, o) => littleEndian ? buf.writeUInt32LE(v, o) : buf.writeUInt32BE(v, o);

    w16(42, 2);
    w32(ifdOffset, 4);
    w16(numEntries, ifdOffset);

    // BitsPerSample array (4 x SHORT = 8 bytes)
    for (let i = 0; i < 4; i++) w16(bitsPerSample, bpsOffset + i * 2);

    const entries = [
        [256, 4, 1, width],
        [257, 4, 1, height],
        [258, 3, 4, bpsOffset],
        [259, 3, 1, compression],
        [262, 3, 1, 2], // RGB
        [273, 4, 1, stripOffset],
        [277, 3, 1, 4], // SamplesPerPixel
        [278, 4, 1, height], // RowsPerStrip
        [279, 4, 1, stripData.length],
        [284, 3, 1, 1], // Chunky
        [317, 3, 1, predictor],
        [338, 3, 1, extraSamples]
    ];

    entries.forEach((e, idx) => {
        const off = ifdOffset + 2 + idx * 12;
        w16(e[0], off);
        w16(e[1], off + 2);
        w32(e[2], off + 4);
        if (e[1] === 3 && e[2] === 1) {
            w16(e[3], off + 8);
        } else {
            w32(e[3], off + 8);
        }
    });

    w32(0, ifdOffset + 2 + numEntries * 12); // next IFD = 0
    stripData.copy(buf, stripOffset);
    return buf;
}

function encodeTiffLzw(src) {
    const outBytes = [];
    let bitBuf = 0;
    let bitCount = 0;

    function writeBits(code, size) {
        bitBuf = (bitBuf << size) | code;
        bitCount += size;
        while (bitCount >= 8) {
            bitCount -= 8;
            outBytes.push((bitBuf >>> bitCount) & 0xFF);
        }
    }

    let dict = new Map();
    function reset() {
        dict = new Map();
        for (let i = 0; i < 256; i++) dict.set(String.fromCharCode(i), i);
    }

    reset();
    let codeSize = 9;
    let nextCode = 258;
    writeBits(256, codeSize); // CLEAR

    let w = '';
    for (let i = 0; i < src.length; i++) {
        const c = String.fromCharCode(src[i]);
        const wc = w + c;
        if (dict.has(wc)) {
            w = wc;
        } else {
            writeBits(dict.get(w), codeSize);
            if (nextCode < 4095) {
                dict.set(wc, nextCode++);
                if (nextCode === 512) codeSize = 10;
                else if (nextCode === 1024) codeSize = 11;
                else if (nextCode === 2048) codeSize = 12;
            } else {
                writeBits(256, codeSize);
                reset();
                codeSize = 9;
                nextCode = 258;
            }
            w = c;
        }
    }
    if (w !== '') {
        writeBits(dict.get(w), codeSize);
    }
    writeBits(257, codeSize); // EOI
    if (bitCount > 0) {
        outBytes.push((bitBuf << (8 - bitCount)) & 0xFF);
    }
    return Buffer.from(outBytes);
}

// ============================================================================
// Tests
// ============================================================================
let passed = 0;
function test(name, fn) {
    try {
        fn();
        console.log('  [PASS]', name);
        passed++;
    } catch (err) {
        console.error('  [FAIL]', name);
        console.error(err);
        process.exitCode = 1;
    }
}

console.log('Running Sprite Sheet Exporter test suite...\n');

test('PNG encode & decode round-trip preserves exact RGBA pixels', () => {
    const w = 8, h = 6;
    const rgba = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) {
        rgba[i * 4] = (i * 17) & 255;
        rgba[i * 4 + 1] = (i * 31) & 255;
        rgba[i * 4 + 2] = (i * 47) & 255;
        rgba[i * 4 + 3] = (i % 3 === 0) ? 0 : (i % 2 === 0 ? 128 : 255);
    }
    const png = codec.encodePng(w, h, rgba);
    const decoded = codec.decodePng(png);
    assert.strictEqual(decoded.width, w);
    assert.strictEqual(decoded.height, h);
    assert.ok(decoded.data.equals(rgba), 'Decoded RGBA must match original');
});

test('TIFF decode: Little-Endian Uncompressed 8-bit Straight RGBA', () => {
    const w = 4, h = 4;
    const rgba = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) {
        rgba[i * 4] = 200;
        rgba[i * 4 + 1] = 100;
        rgba[i * 4 + 2] = 50;
        rgba[i * 4 + 3] = (i < 8) ? 255 : 0;
    }
    const tiff = buildTestTiff({ width: w, height: h, rgba, bitsPerSample: 8, littleEndian: true, compression: 1, extraSamples: 2 });
    const decoded = codec.decodeImageBuffer(tiff);
    assert.strictEqual(decoded.width, w);
    assert.strictEqual(decoded.height, h);
    assert.ok(decoded.data.equals(rgba));
});

test('TIFF decode: Big-Endian 16-bit Premultiplied Alpha un-premultiplies cleanly', () => {
    const w = 2, h = 2;
    // Pixel 0: straight (200, 100, 50, a=128) -> premultiplied ~(100, 50, 25, a=128)
    // Pixel 1: fully transparent (0, 0, 0, 0)
    // Pixel 2: opaque (255, 0, 128, 255)
    // Pixel 3: straight (255, 255, 255, a=255)
    const premul = Buffer.from([
        100, 50, 25, 128,
        0, 0, 0, 0,
        255, 0, 128, 255,
        255, 255, 255, 255
    ]);
    const tiff = buildTestTiff({ width: w, height: h, rgba: premul, bitsPerSample: 16, littleEndian: false, compression: 1, extraSamples: 1 });
    const decoded = codec.decodeTiff(tiff);
    assert.ok(Math.abs(decoded.data[0] - 199) <= 2, 'R un-premultiplied');
    assert.ok(Math.abs(decoded.data[1] - 100) <= 2, 'G un-premultiplied');
    assert.ok(Math.abs(decoded.data[2] - 50) <= 2, 'B un-premultiplied');
    assert.strictEqual(decoded.data[3], 128);
    assert.strictEqual(decoded.data[7], 0);
    assert.strictEqual(decoded.data[8], 255);
    assert.strictEqual(decoded.data[11], 255);
});

test('TIFF decode: Deflate compression + Horizontal Differencing Predictor (2)', () => {
    const w = 16, h = 8;
    const rgba = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const p = (y * w + x) * 4;
            rgba[p] = x * 15;
            rgba[p + 1] = y * 30;
            rgba[p + 2] = (x + y) * 10;
            rgba[p + 3] = 255;
        }
    }
    const tiff = buildTestTiff({ width: w, height: h, rgba, compression: 8, predictor: 2 });
    const decoded = codec.decodeTiff(tiff);
    assert.ok(decoded.data.equals(rgba));
});

test('TIFF decode: PackBits compression', () => {
    const w = 10, h = 4;
    const rgba = Buffer.alloc(w * h * 4, 180);
    const tiff = buildTestTiff({ width: w, height: h, rgba, compression: 32773 });
    const decoded = codec.decodeTiff(tiff);
    assert.ok(decoded.data.equals(rgba));
});

test('TIFF decode: LZW compression (MSB-first early-change)', () => {
    const w = 24, h = 12;
    const rgba = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) {
        rgba[i * 4] = (i % 4 === 0) ? 255 : 40;
        rgba[i * 4 + 1] = (i % 7) * 30;
        rgba[i * 4 + 2] = (i % 13) * 18;
        rgba[i * 4 + 3] = 255;
    }
    const tiff = buildTestTiff({ width: w, height: h, rgba, compression: 5, predictor: 2 });
    const decoded = codec.decodeTiff(tiff);
    assert.ok(decoded.data.equals(rgba));
});

test('Resizer preserves pure white color on semi-transparent edges (no black halo)', () => {
    // 4x4 image: left half is opaque white (255,255,255,255), right half is transparent black (0,0,0,0)
    const src = Buffer.alloc(4 * 4 * 4);
    for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 2; x++) {
            const p = (y * 4 + x) * 4;
            src[p] = 255; src[p + 1] = 255; src[p + 2] = 255; src[p + 3] = 255;
        }
    }
    // Downscale 4x4 -> 1x1: average alpha = 50% (~128), color MUST still be pure white (255,255,255)
    const dst = stitcher.resizeRgba(src, 4, 4, 1, 1);
    assert.strictEqual(dst[0], 255);
    assert.strictEqual(dst[1], 255);
    assert.strictEqual(dst[2], 255);
    assert.ok(Math.abs(dst[3] - 128) <= 1);
});

test('Resizer upscaling produces valid smooth RGBA', () => {
    const src = Buffer.from([
        255, 0, 0, 255,   0, 255, 0, 255,
        0, 0, 255, 255,   255, 255, 0, 255
    ]);
    const dst = stitcher.resizeRgba(src, 2, 2, 6, 6);
    assert.strictEqual(dst.length, 6 * 6 * 4);
    assert.strictEqual(dst[0], 255); // top-left red
    assert.strictEqual(dst[3], 255); // opaque
});

test('calculateGrid computes auto square and manual column layouts', () => {
    assert.deepStrictEqual(stitcher.calculateGrid(1, 0), { cols: 1, rows: 1 });
    assert.deepStrictEqual(stitcher.calculateGrid(5, 0), { cols: 3, rows: 2 });
    assert.deepStrictEqual(stitcher.calculateGrid(9, 0), { cols: 3, rows: 3 });
    assert.deepStrictEqual(stitcher.calculateGrid(10, 5), { cols: 5, rows: 2 });
    assert.deepStrictEqual(stitcher.calculateGrid(4, 10), { cols: 4, rows: 1 });
});

test('End-to-end stitchFrames: mixed PNG & TIFF -> transparent sprite sheet & non-transparent mode', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sprite_ae_test_'));
    try {
        // Create 5 distinct 16x8 frames (3 PNGs + 2 TIFFs)
        const colors = [
            [255, 0, 0, 255],
            [0, 255, 0, 255],
            [0, 0, 255, 255],
            [255, 255, 0, 128],
            [255, 0, 255, 255]
        ];
        colors.forEach((col, i) => {
            const buf = Buffer.alloc(16 * 8 * 4);
            for (let p = 0; p < 16 * 8; p++) {
                buf[p * 4] = col[0];
                buf[p * 4 + 1] = col[1];
                buf[p * 4 + 2] = col[2];
                buf[p * 4 + 3] = col[3];
            }
            if (i < 3) {
                fs.writeFileSync(path.join(tmp, 'frame_' + String(i).padStart(5, '0') + '.png'), codec.encodePng(16, 8, buf));
            } else {
                fs.writeFileSync(
                    path.join(tmp, 'frame_' + String(i).padStart(5, '0') + '.tif'),
                    buildTestTiff({ width: 16, height: 8, rgba: buf, compression: 1 })
                );
            }
        });

        const frameFiles = stitcher.listSortedFrameFiles(tmp, 5);
        assert.strictEqual(frameFiles.length, 5);

        // 1. Transparent sprite sheet (5 frames -> 3x2 grid, 8x4 per frame -> 24x8 sheet)
        const outTransparent = path.join(tmp, 'out_transparent.png');
        const res1 = stitcher.stitchFrames({
            frameFiles,
            frameWidth: 8,
            frameHeight: 4,
            transparent: true,
            outputPath: outTransparent,
            overwrite: true
        });
        assert.strictEqual(res1.cols, 3);
        assert.strictEqual(res1.rows, 2);
        assert.strictEqual(res1.sheetWidth, 24);
        assert.strictEqual(res1.sheetHeight, 8);

        const sheet1 = codec.decodeImageFile(res1.outputPath);
        assert.strictEqual(sheet1.width, 24);
        assert.strictEqual(sheet1.height, 8);
        // Cell (0,0) = Red
        assert.strictEqual(sheet1.data[0], 255);
        assert.strictEqual(sheet1.data[1], 0);
        assert.strictEqual(sheet1.data[3], 255);
        // Cell (2,1) = Empty 6th slot -> fully transparent (0,0,0,0)
        const emptyCellOff = (4 * 24 + 16) * 4;
        assert.strictEqual(sheet1.data[emptyCellOff + 3], 0);

        // 2. Non-transparent sprite sheet with overwrite=false (auto-increments _001)
        const res2 = stitcher.stitchFrames({
            frameFiles,
            frameWidth: 8,
            frameHeight: 4,
            transparent: false,
            backgroundColor: '#102030',
            outputPath: outTransparent,
            overwrite: false
        });
        assert.ok(res2.outputPath.endsWith('out_transparent_001.png'));
        const sheet2 = codec.decodeImageFile(res2.outputPath);
        // Empty 6th slot must be filled with #102030 (16, 32, 48, 255)
        assert.strictEqual(sheet2.data[emptyCellOff], 16);
        assert.strictEqual(sheet2.data[emptyCellOff + 1], 32);
        assert.strictEqual(sheet2.data[emptyCellOff + 2], 48);
        assert.strictEqual(sheet2.data[emptyCellOff + 3], 255);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

console.log('\n' + passed + ' tests passed.');
