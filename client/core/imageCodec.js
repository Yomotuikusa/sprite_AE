'use strict';

/**
 * Pure Node.js (built-in zlib only, zero external npm dependencies)
 * PNG Encoder / Decoder and TIFF Decoder for Adobe After Effects CEP 12.
 *
 * Output pixel format for all decoders:
 *   { width: number, height: number, data: Buffer }
 * where `data` is 8-bit Straight RGBA (4 bytes per pixel, length = width * height * 4).
 */

const fs = require('fs');
const zlib = require('zlib');

// ============================================================================
// CRC32 Table for PNG
// ============================================================================
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
}

// ============================================================================
// PNG Encoder (8-bit RGBA)
// ============================================================================
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

function makePngChunk(typeStr, dataBuf) {
    const len = dataBuf.length;
    const chunk = Buffer.allocUnsafe(12 + len);
    chunk.writeUInt32BE(len, 0);
    chunk.write(typeStr, 4, 4, 'ascii');
    if (len > 0) {
        dataBuf.copy(chunk, 8);
    }
    const crc = crc32(chunk.subarray(4, 8 + len));
    chunk.writeUInt32BE(crc, 8 + len);
    return chunk;
}

/**
 * Encode 8-bit RGBA buffer into a standard PNG Buffer.
 * Uses Sub filter (type 1) for fast, effective compression.
 */
function encodePng(width, height, rgba) {
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
        throw new Error('無効な画像サイズです: ' + width + 'x' + height);
    }
    const expectedLen = width * height * 4;
    if (!rgba || rgba.length < expectedLen) {
        throw new Error('RGBAバッファのサイズが不足しています。');
    }

    const ihdr = Buffer.allocUnsafe(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type: RGBA
    ihdr[10] = 0; // compression method
    ihdr[11] = 0; // filter method
    ihdr[12] = 0; // interlace: none

    const rowBytes = width * 4;
    const raw = Buffer.allocUnsafe((rowBytes + 1) * height);

    for (let y = 0; y < height; y++) {
        const srcRowStart = y * rowBytes;
        const dstRowStart = y * (rowBytes + 1);
        raw[dstRowStart] = 1; // Filter type 1: Sub (bpp = 4)
        for (let x = 0; x < 4; x++) {
            raw[dstRowStart + 1 + x] = rgba[srcRowStart + x];
        }
        for (let x = 4; x < rowBytes; x++) {
            raw[dstRowStart + 1 + x] = (rgba[srcRowStart + x] - rgba[srcRowStart + x - 4]) & 0xFF;
        }
    }

    const compressed = zlib.deflateSync(raw, { level: 6 });

    return Buffer.concat([
        PNG_SIGNATURE,
        makePngChunk('IHDR', ihdr),
        makePngChunk('IDAT', compressed),
        makePngChunk('IEND', Buffer.alloc(0))
    ]);
}

// ============================================================================
// PNG Decoder
// ============================================================================
function paethPredictor(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
}

function decodePng(buf) {
    if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
        throw new Error('有効なPNGファイルではありません。');
    }

    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    let palette = null;
    let trns = null;
    const idatChunks = [];

    let offset = 8;
    while (offset + 12 <= buf.length) {
        const length = buf.readUInt32BE(offset);
        const type = buf.toString('ascii', offset + 4, offset + 8);
        const dataStart = offset + 8;
        const dataEnd = dataStart + length;
        if (dataEnd + 4 > buf.length) {
            throw new Error('PNGチャンクが破損しています: ' + type);
        }

        if (type === 'IHDR') {
            width = buf.readUInt32BE(dataStart);
            height = buf.readUInt32BE(dataStart + 4);
            bitDepth = buf[dataStart + 8];
            colorType = buf[dataStart + 9];
            interlace = buf[dataStart + 12];
        } else if (type === 'PLTE') {
            palette = buf.subarray(dataStart, dataEnd);
        } else if (type === 'tRNS') {
            trns = buf.subarray(dataStart, dataEnd);
        } else if (type === 'IDAT') {
            idatChunks.push(buf.subarray(dataStart, dataEnd));
        } else if (type === 'IEND') {
            break;
        }
        offset = dataEnd + 4;
    }

    if (width <= 0 || height <= 0) {
        throw new Error('PNG IHDR チャンクが見つかりません。');
    }
    if (interlace !== 0) {
        throw new Error('インターレースPNGには対応していません。');
    }

    let channels;
    switch (colorType) {
        case 0: channels = 1; break; // Grayscale
        case 2: channels = 3; break; // RGB
        case 3: channels = 1; break; // Indexed
        case 4: channels = 2; break; // Grayscale + Alpha
        case 6: channels = 4; break; // RGBA
        default:
            throw new Error('未対応のPNGカラータイプです: ' + colorType);
    }

    const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
    const bitsPerPixel = channels * bitDepth;
    const bytesPerPixel = Math.max(1, Math.ceil(bitsPerPixel / 8));
    const rowBytes = Math.ceil((width * bitsPerPixel) / 8);

    const unfiltered = Buffer.allocUnsafe(rowBytes * height);
    let inPos = 0;

    for (let y = 0; y < height; y++) {
        const filterType = inflated[inPos++];
        const rowOut = y * rowBytes;
        const prevRowOut = (y - 1) * rowBytes;

        for (let i = 0; i < rowBytes; i++) {
            const rawByte = inflated[inPos++];
            const a = i >= bytesPerPixel ? unfiltered[rowOut + i - bytesPerPixel] : 0;
            const b = y > 0 ? unfiltered[prevRowOut + i] : 0;
            const c = (y > 0 && i >= bytesPerPixel) ? unfiltered[prevRowOut + i - bytesPerPixel] : 0;

            let val;
            switch (filterType) {
                case 0: val = rawByte; break;
                case 1: val = (rawByte + a) & 0xFF; break;
                case 2: val = (rawByte + b) & 0xFF; break;
                case 3: val = (rawByte + ((a + b) >>> 1)) & 0xFF; break;
                case 4: val = (rawByte + paethPredictor(a, b, c)) & 0xFF; break;
                default:
                    throw new Error('未対応のPNGフィルタ種別です: ' + filterType);
            }
            unfiltered[rowOut + i] = val;
        }
    }

    const rgba = Buffer.allocUnsafe(width * height * 4);

    if (colorType === 6 && bitDepth === 8) {
        unfiltered.copy(rgba, 0, 0, width * height * 4);
    } else if (colorType === 6 && bitDepth === 16) {
        let src = 0;
        let dst = 0;
        for (let i = 0; i < width * height; i++) {
            rgba[dst++] = unfiltered[src];
            rgba[dst++] = unfiltered[src + 2];
            rgba[dst++] = unfiltered[src + 4];
            rgba[dst++] = unfiltered[src + 6];
            src += 8;
        }
    } else if (colorType === 2 && bitDepth === 8) {
        const hasTrns = trns && trns.length >= 6;
        const trR = hasTrns ? trns.readUInt16BE(0) & 0xFF : -1;
        const trG = hasTrns ? trns.readUInt16BE(2) & 0xFF : -1;
        const trB = hasTrns ? trns.readUInt16BE(4) & 0xFF : -1;
        let src = 0;
        let dst = 0;
        for (let i = 0; i < width * height; i++) {
            const r = unfiltered[src++];
            const g = unfiltered[src++];
            const b = unfiltered[src++];
            rgba[dst++] = r;
            rgba[dst++] = g;
            rgba[dst++] = b;
            rgba[dst++] = (hasTrns && r === trR && g === trG && b === trB) ? 0 : 255;
        }
    } else if (colorType === 2 && bitDepth === 16) {
        const hasTrns = trns && trns.length >= 6;
        const trR = hasTrns ? trns.readUInt16BE(0) : -1;
        const trG = hasTrns ? trns.readUInt16BE(2) : -1;
        const trB = hasTrns ? trns.readUInt16BE(4) : -1;
        let src = 0;
        let dst = 0;
        for (let i = 0; i < width * height; i++) {
            const r16 = unfiltered.readUInt16BE(src);
            const g16 = unfiltered.readUInt16BE(src + 2);
            const b16 = unfiltered.readUInt16BE(src + 4);
            rgba[dst++] = r16 >>> 8;
            rgba[dst++] = g16 >>> 8;
            rgba[dst++] = b16 >>> 8;
            rgba[dst++] = (hasTrns && r16 === trR && g16 === trG && b16 === trB) ? 0 : 255;
            src += 6;
        }
    } else if (colorType === 4 && (bitDepth === 8 || bitDepth === 16)) {
        const step = bitDepth === 16 ? 2 : 1;
        let src = 0;
        let dst = 0;
        for (let i = 0; i < width * height; i++) {
            const v = unfiltered[src];
            const a = unfiltered[src + step];
            rgba[dst++] = v;
            rgba[dst++] = v;
            rgba[dst++] = v;
            rgba[dst++] = a;
            src += step * 2;
        }
    } else if (colorType === 0) {
        const hasTrns = trns && trns.length >= 2;
        const trVal = hasTrns ? trns.readUInt16BE(0) : -1;
        const maxSample = (1 << bitDepth) - 1;
        let dst = 0;
        for (let y = 0; y < height; y++) {
            const rowStart = y * rowBytes;
            for (let x = 0; x < width; x++) {
                let sample;
                if (bitDepth === 8) {
                    sample = unfiltered[rowStart + x];
                } else if (bitDepth === 16) {
                    sample = unfiltered.readUInt16BE(rowStart + x * 2);
                } else {
                    const bitPos = x * bitDepth;
                    const byteVal = unfiltered[rowStart + (bitPos >>> 3)];
                    const shift = 8 - bitDepth - (bitPos & 7);
                    sample = (byteVal >>> shift) & maxSample;
                }
                const v8 = bitDepth === 16 ? (sample >>> 8) : Math.round((sample * 255) / maxSample);
                rgba[dst++] = v8;
                rgba[dst++] = v8;
                rgba[dst++] = v8;
                rgba[dst++] = (hasTrns && sample === trVal) ? 0 : 255;
            }
        }
    } else if (colorType === 3) {
        if (!palette) {
            throw new Error('インデックスカラーPNGに PLTE チャンクがありません。');
        }
        const mask = (1 << bitDepth) - 1;
        let dst = 0;
        for (let y = 0; y < height; y++) {
            const rowStart = y * rowBytes;
            for (let x = 0; x < width; x++) {
                let idx;
                if (bitDepth === 8) {
                    idx = unfiltered[rowStart + x];
                } else {
                    const bitPos = x * bitDepth;
                    const byteVal = unfiltered[rowStart + (bitPos >>> 3)];
                    const shift = 8 - bitDepth - (bitPos & 7);
                    idx = (byteVal >>> shift) & mask;
                }
                const p = idx * 3;
                rgba[dst++] = palette[p] || 0;
                rgba[dst++] = palette[p + 1] || 0;
                rgba[dst++] = palette[p + 2] || 0;
                rgba[dst++] = (trns && idx < trns.length) ? trns[idx] : 255;
            }
        }
    } else {
        throw new Error('未対応のPNGフォーマットです (colorType=' + colorType + ', bitDepth=' + bitDepth + ')');
    }

    return { width, height, data: rgba };
}

// ============================================================================
// TIFF Decoder (Uncompressed, LZW, PackBits, Deflate; 8/16-bit; RGB/RGBA;
// Little-Endian & Big-Endian; Predictor 1/2; Straight & Premultiplied Alpha)
// ============================================================================
function decodePackBits(src) {
    const out = [];
    let i = 0;
    while (i < src.length) {
        let n = src[i++];
        if (n > 127) n -= 256; // signed int8
        if (n >= 0) {
            const count = n + 1;
            for (let k = 0; k < count && i < src.length; k++) {
                out.push(src[i++]);
            }
        } else if (n !== -128) {
            const count = 1 - n;
            const val = i < src.length ? src[i++] : 0;
            for (let k = 0; k < count; k++) {
                out.push(val);
            }
        }
    }
    return Buffer.from(out);
}

/**
 * TIFF LZW Decoder (MSB-first, early-change bit width transition 9->12 bits).
 */
function decodeTiffLzw(src, expectedBytes) {
    const CLEAR_CODE = 256;
    const EOI_CODE = 257;

    let bitPos = 0;
    const totalBits = src.length * 8;

    function readCode(codeSize) {
        if (bitPos + codeSize > totalBits) return EOI_CODE;
        let code = 0;
        let remaining = codeSize;
        while (remaining > 0) {
            const byteIndex = bitPos >>> 3;
            const bitOffset = bitPos & 7;
            const bitsAvailable = 8 - bitOffset;
            const take = Math.min(remaining, bitsAvailable);
            const shift = bitsAvailable - take;
            const mask = (1 << take) - 1;
            code = (code << take) | ((src[byteIndex] >>> shift) & mask);
            bitPos += take;
            remaining -= take;
        }
        return code;
    }

    // Dictionary stored as prefix + suffix arrays for speed and low memory
    const prefix = new Int32Array(4096);
    const suffix = new Uint8Array(4096);
    const length = new Int32Array(4096);
    const stack = new Uint8Array(4096);

    function resetTable() {
        for (let i = 0; i < 256; i++) {
            prefix[i] = -1;
            suffix[i] = i;
            length[i] = 1;
        }
    }

    resetTable();
    let codeSize = 9;
    let nextCode = 258;
    let oldCode = -1;

    let outCap = Math.max(expectedBytes || 4096, 1024);
    let out = Buffer.allocUnsafe(outCap);
    let outPos = 0;

    function ensureCapacity(extra) {
        if (outPos + extra <= outCap) return;
        while (outPos + extra > outCap) {
            outCap *= 2;
        }
        const grown = Buffer.allocUnsafe(outCap);
        out.copy(grown, 0, 0, outPos);
        out = grown;
    }

    function emitEntry(code) {
        let len = 0;
        let c = code;
        while (c >= 0 && len < 4096) {
            stack[len++] = suffix[c];
            c = prefix[c];
        }
        ensureCapacity(len);
        for (let i = len - 1; i >= 0; i--) {
            out[outPos++] = stack[i];
        }
        return stack[len - 1]; // first byte of entry
    }

    function firstByteOf(code) {
        let c = code;
        while (prefix[c] >= 0) {
            c = prefix[c];
        }
        return suffix[c];
    }

    while (true) {
        const code = readCode(codeSize);
        if (code === EOI_CODE) break;

        if (code === CLEAR_CODE) {
            resetTable();
            codeSize = 9;
            nextCode = 258;
            oldCode = -1;
            continue;
        }

        if (oldCode === -1) {
            if (code >= 256) continue;
            ensureCapacity(1);
            out[outPos++] = code;
            oldCode = code;
            continue;
        }

        let firstChar;
        if (code < nextCode) {
            firstChar = emitEntry(code);
        } else if (code === nextCode) {
            firstChar = firstByteOf(oldCode);
            emitEntry(oldCode);
            ensureCapacity(1);
            out[outPos++] = firstChar;
        } else {
            throw new Error('TIFF LZW データが不正です (code=' + code + ', nextCode=' + nextCode + ')');
        }

        if (nextCode < 4096) {
            prefix[nextCode] = oldCode;
            suffix[nextCode] = firstChar;
            length[nextCode] = length[oldCode] + 1;
            nextCode++;

            // TIFF LZW uses early-change: bump codeSize when nextCode reaches (2^codeSize - 1)
            if (nextCode === 511) codeSize = 10;
            else if (nextCode === 1023) codeSize = 11;
            else if (nextCode === 2047) codeSize = 12;
        }

        oldCode = code;
    }

    return out.subarray(0, outPos);
}

function applyHorizontalPredictor(raw, rowWidth, rowCount, samplesPerPixel, bitsPerSample, littleEndian) {
    if (bitsPerSample === 8) {
        const stride = rowWidth * samplesPerPixel;
        for (let r = 0; r < rowCount; r++) {
            const rowStart = r * stride;
            for (let i = samplesPerPixel; i < stride; i++) {
                raw[rowStart + i] = (raw[rowStart + i] + raw[rowStart + i - samplesPerPixel]) & 0xFF;
            }
        }
    } else if (bitsPerSample === 16) {
        const sampleStride = rowWidth * samplesPerPixel;
        const byteStride = sampleStride * 2;
        for (let r = 0; r < rowCount; r++) {
            const rowStart = r * byteStride;
            for (let s = samplesPerPixel; s < sampleStride; s++) {
                const curOff = rowStart + s * 2;
                const prevOff = rowStart + (s - samplesPerPixel) * 2;
                const cur = littleEndian ? raw.readUInt16LE(curOff) : raw.readUInt16BE(curOff);
                const prev = littleEndian ? raw.readUInt16LE(prevOff) : raw.readUInt16BE(prevOff);
                const sum = (cur + prev) & 0xFFFF;
                if (littleEndian) raw.writeUInt16LE(sum, curOff);
                else raw.writeUInt16BE(sum, curOff);
            }
        }
    }
}

function decodeTiff(buf) {
    if (buf.length < 8) {
        throw new Error('有効なTIFFファイルではありません。');
    }

    const byteOrder = buf.toString('ascii', 0, 2);
    let littleEndian;
    if (byteOrder === 'II') littleEndian = true;
    else if (byteOrder === 'MM') littleEndian = false;
    else throw new Error('TIFFバイトオーダーが不正です: ' + byteOrder);

    const readU16 = (off) => littleEndian ? buf.readUInt16LE(off) : buf.readUInt16BE(off);
    const readU32 = (off) => littleEndian ? buf.readUInt32LE(off) : buf.readUInt32BE(off);

    const magic = readU16(2);
    if (magic !== 42) {
        throw new Error('未対応のTIFFマジック番号です: ' + magic);
    }

    const ifdOffset = readU32(4);
    const entryCount = readU16(ifdOffset);

    const TYPE_SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
    const tags = {};

    for (let i = 0; i < entryCount; i++) {
        const entryOff = ifdOffset + 2 + i * 12;
        const tagId = readU16(entryOff);
        const type = readU16(entryOff + 2);
        const count = readU32(entryOff + 4);
        const typeSize = TYPE_SIZES[type] || 1;
        const totalSize = count * typeSize;
        const valueOff = totalSize <= 4 ? (entryOff + 8) : readU32(entryOff + 8);

        const values = [];
        for (let k = 0; k < count; k++) {
            const p = valueOff + k * typeSize;
            if (type === 1 || type === 7) values.push(buf[p]);
            else if (type === 3) values.push(readU16(p));
            else if (type === 4) values.push(readU32(p));
            else if (type === 6) values.push(buf.readInt8(p));
            else if (type === 8) values.push(littleEndian ? buf.readInt16LE(p) : buf.readInt16BE(p));
            else if (type === 9) values.push(littleEndian ? buf.readInt32LE(p) : buf.readInt32BE(p));
            else values.push(buf[p]);
        }
        tags[tagId] = values;
    }

    const getScalar = (id, def) => (tags[id] && tags[id].length > 0) ? tags[id][0] : def;

    const width = getScalar(256, 0);
    const height = getScalar(257, 0);
    const bpsArr = tags[258] || [8];
    const bitsPerSample = bpsArr[0];
    const compression = getScalar(259, 1);
    const photometric = getScalar(262, 2);
    const samplesPerPixel = getScalar(277, bpsArr.length || 1);
    const rowsPerStrip = getScalar(278, height);
    const planarConfig = getScalar(284, 1);
    const predictor = getScalar(317, 1);
    const extraSamples = tags[338] || [];

    if (width <= 0 || height <= 0) {
        throw new Error('TIFFサイズ情報が不正です。');
    }
    if (bitsPerSample !== 8 && bitsPerSample !== 16) {
        throw new Error('未対応のTIFFビット深度です: ' + bitsPerSample + 'bit（8bitまたは16bitに対応）');
    }

    function decompressBlock(rawSlice, expectedLen) {
        switch (compression) {
            case 1: // Uncompressed
                return Buffer.from(rawSlice);
            case 5: // LZW
                return decodeTiffLzw(rawSlice, expectedLen);
            case 8:
            case 32946: // Deflate / Adobe Deflate
                return zlib.inflateSync(rawSlice);
            case 32773: // PackBits
                return decodePackBits(rawSlice);
            default:
                throw new Error('未対応のTIFF圧縮方式です (compression=' + compression + ')');
        }
    }

    const bytesPerSample = bitsPerSample / 8;
    const isPremultiplied = extraSamples.length > 0 && extraSamples[0] === 1;

    // Decode into raw interleaved samples buffer (width * height * samplesPerPixel * bytesPerSample)
    const pixelBuf = Buffer.alloc(width * height * samplesPerPixel * bytesPerSample);

    if (tags[273] && tags[279]) {
        // Striped TIFF
        const stripOffsets = tags[273];
        const stripByteCounts = tags[279];

        if (planarConfig === 1) {
            let currentRow = 0;
            for (let s = 0; s < stripOffsets.length && currentRow < height; s++) {
                const stripRows = Math.min(rowsPerStrip, height - currentRow);
                const expectedLen = stripRows * width * samplesPerPixel * bytesPerSample;
                const slice = buf.subarray(stripOffsets[s], stripOffsets[s] + stripByteCounts[s]);
                const decomp = decompressBlock(slice, expectedLen);
                if (predictor === 2) {
                    applyHorizontalPredictor(decomp, width, stripRows, samplesPerPixel, bitsPerSample, littleEndian);
                }
                const dstOff = currentRow * width * samplesPerPixel * bytesPerSample;
                decomp.copy(pixelBuf, dstOff, 0, Math.min(decomp.length, expectedLen));
                currentRow += stripRows;
            }
        } else if (planarConfig === 2) {
            // Separate planes
            const stripsPerPlane = Math.ceil(height / rowsPerStrip);
            for (let plane = 0; plane < samplesPerPixel; plane++) {
                let currentRow = 0;
                for (let s = 0; s < stripsPerPlane && currentRow < height; s++) {
                    const stripIdx = plane * stripsPerPlane + s;
                    const stripRows = Math.min(rowsPerStrip, height - currentRow);
                    const expectedLen = stripRows * width * bytesPerSample;
                    const slice = buf.subarray(stripOffsets[stripIdx], stripOffsets[stripIdx] + stripByteCounts[stripIdx]);
                    const decomp = decompressBlock(slice, expectedLen);
                    if (predictor === 2) {
                        applyHorizontalPredictor(decomp, width, stripRows, 1, bitsPerSample, littleEndian);
                    }
                    for (let r = 0; r < stripRows; r++) {
                        for (let x = 0; x < width; x++) {
                            const srcOff = (r * width + x) * bytesPerSample;
                            const dstOff = (((currentRow + r) * width + x) * samplesPerPixel + plane) * bytesPerSample;
                            for (let b = 0; b < bytesPerSample; b++) {
                                pixelBuf[dstOff + b] = decomp[srcOff + b];
                            }
                        }
                    }
                    currentRow += stripRows;
                }
            }
        } else {
            throw new Error('未対応のTIFF PlanarConfiguration です: ' + planarConfig);
        }
    } else if (tags[324] && tags[325]) {
        // Tiled TIFF
        const tileW = getScalar(322, width);
        const tileH = getScalar(323, height);
        const tileOffsets = tags[324];
        const tileByteCounts = tags[325];
        const tilesAcross = Math.ceil(width / tileW);
        const tilesDown = Math.ceil(height / tileH);

        for (let ty = 0; ty < tilesDown; ty++) {
            for (let tx = 0; tx < tilesAcross; tx++) {
                const idx = ty * tilesAcross + tx;
                const expectedLen = tileW * tileH * samplesPerPixel * bytesPerSample;
                const slice = buf.subarray(tileOffsets[idx], tileOffsets[idx] + tileByteCounts[idx]);
                const decomp = decompressBlock(slice, expectedLen);
                if (predictor === 2) {
                    applyHorizontalPredictor(decomp, tileW, tileH, samplesPerPixel, bitsPerSample, littleEndian);
                }
                const copyW = Math.min(tileW, width - tx * tileW);
                const copyH = Math.min(tileH, height - ty * tileH);
                for (let row = 0; row < copyH; row++) {
                    const srcRowOff = row * tileW * samplesPerPixel * bytesPerSample;
                    const dstRowOff = ((ty * tileH + row) * width + tx * tileW) * samplesPerPixel * bytesPerSample;
                    decomp.copy(pixelBuf, dstRowOff, srcRowOff, srcRowOff + copyW * samplesPerPixel * bytesPerSample);
                }
            }
        }
    } else {
        throw new Error('TIFFのストリップまたはタイル情報が見つかりません。');
    }

    // Convert raw pixelBuf -> 8-bit Straight RGBA
    const rgba = Buffer.allocUnsafe(width * height * 4);
    const readSample8 = (byteOff) => {
        if (bitsPerSample === 8) return pixelBuf[byteOff];
        const v16 = littleEndian ? pixelBuf.readUInt16LE(byteOff) : pixelBuf.readUInt16BE(byteOff);
        return Math.round((v16 * 255) / 65535);
    };

    const pixelStrideBytes = samplesPerPixel * bytesPerSample;
    for (let i = 0; i < width * height; i++) {
        const src = i * pixelStrideBytes;
        const dst = i * 4;
        let r, g, b, a;

        if (photometric === 2 && samplesPerPixel >= 3) {
            r = readSample8(src);
            g = readSample8(src + bytesPerSample);
            b = readSample8(src + bytesPerSample * 2);
            a = samplesPerPixel >= 4 ? readSample8(src + bytesPerSample * 3) : 255;
        } else if (photometric === 1 || photometric === 0) {
            let v = readSample8(src);
            if (photometric === 0) v = 255 - v; // WhiteIsZero
            r = g = b = v;
            a = samplesPerPixel >= 2 ? readSample8(src + bytesPerSample) : 255;
        } else {
            throw new Error('未対応のTIFFカラー空間です (PhotometricInterpretation=' + photometric + ')');
        }

        if (isPremultiplied && samplesPerPixel >= 4) {
            if (a === 0) {
                r = 0; g = 0; b = 0;
            } else if (a < 255) {
                r = Math.min(255, Math.round((r * 255) / a));
                g = Math.min(255, Math.round((g * 255) / a));
                b = Math.min(255, Math.round((b * 255) / a));
            }
        }

        rgba[dst] = r;
        rgba[dst + 1] = g;
        rgba[dst + 2] = b;
        rgba[dst + 3] = a;
    }

    return { width, height, data: rgba };
}

/**
 * Detect image format by file header magic bytes and decode to 8-bit Straight RGBA.
 */
function decodeImageBuffer(buf) {
    if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
        return decodePng(buf);
    }
    if (buf.length >= 4 && (
        (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 42 && buf[3] === 0) ||
        (buf[0] === 0x4D && buf[1] === 0x4D && buf[2] === 0 && buf[3] === 42)
    )) {
        return decodeTiff(buf);
    }
    throw new Error('未対応の画像形式です（PNG または TIFF のみ対応）。');
}

function decodeImageFile(filePath) {
    const buf = fs.readFileSync(filePath);
    return decodeImageBuffer(buf);
}

module.exports = {
    encodePng,
    decodePng,
    decodeTiff,
    decodeImageBuffer,
    decodeImageFile
};
