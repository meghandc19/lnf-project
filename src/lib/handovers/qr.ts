// Minimal pure-TypeScript QR Code generator (Byte mode, ECC Level M, Versions 1-6)
// Used only for rendering handover QR codes in the browser without external packages.

const VERSION_SPECS = [
  { version: 1, size: 21, dataCodewords: 16, eccCodewords: 10 },
  { version: 2, size: 25, dataCodewords: 28, eccCodewords: 16 },
  { version: 3, size: 29, dataCodewords: 44, eccCodewords: 26 },
  { version: 4, size: 33, dataCodewords: 64, eccCodewords: 36 }, // 1 block of 100 total? Wait: V4-M is 2 blocks (32+18 each)!
] as const;

// Version 1-M, 2-M, 3-M, 4-M EC block specs (single-block for V1-V3, 2 blocks for V4-M)
const BLOCK_SPECS: Record<number, { blocks: number; dataPerBlock: number; eccPerBlock: number; align: number[] }> = {
  1: { blocks: 1, dataPerBlock: 16, eccPerBlock: 10, align: [] },
  2: { blocks: 1, dataPerBlock: 28, eccPerBlock: 16, align: [6, 18] },
  3: { blocks: 1, dataPerBlock: 44, eccPerBlock: 26, align: [6, 22] },
  4: { blocks: 2, dataPerBlock: 32, eccPerBlock: 18, align: [6, 26] },
};

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, eccLen: number): Uint8Array {
  const gen = rsGeneratorPoly(eccLen);
  const res = new Uint8Array(data.length + eccLen);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const factor = res[i];
    if (factor === 0) continue;
    for (let j = 0; j < gen.length; j++) {
      res[i + j] ^= gfMul(gen[j], factor);
    }
  }
  return res.slice(data.length);
}

function selectVersion(byteLength: number) {
  for (const spec of VERSION_SPECS) {
    // 4 bits mode + 8 bits length + 8*byteLength + 4 bits terminator <= dataCodewords * 8
    if (12 + byteLength * 8 <= spec.dataCodewords * 8) {
      return spec;
    }
  }
  throw new Error("Handover QR payload exceeds supported length.");
}

function encodeDataCodewords(bytes: Uint8Array, totalDataCodewords: number): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = totalDataCodewords * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const out = new Uint8Array(totalDataCodewords);
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
    out[i / 8] = byte;
  }
  let padIdx = bits.length / 8;
  const pads = [0xec, 0x11];
  let p = 0;
  while (padIdx < totalDataCodewords) {
    out[padIdx++] = pads[p++ % 2];
  }
  return out;
}

export function generateQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const spec = selectVersion(bytes.length);
  const blockSpec = BLOCK_SPECS[spec.version];
  const size = spec.size;

  const data = encodeDataCodewords(bytes, spec.dataCodewords);
  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];
  for (let b = 0; b < blockSpec.blocks; b++) {
    const slice = data.slice(b * blockSpec.dataPerBlock, (b + 1) * blockSpec.dataPerBlock);
    dataBlocks.push(slice);
    eccBlocks.push(rsRemainder(slice, blockSpec.eccPerBlock));
  }

  const interleaved: number[] = [];
  for (let i = 0; i < blockSpec.dataPerBlock; i++) {
    for (const blk of dataBlocks) interleaved.push(blk[i]);
  }
  for (let i = 0; i < blockSpec.eccPerBlock; i++) {
    for (const blk of eccBlocks) interleaved.push(blk[i]);
  }

  const grid: (boolean | null)[][] = Array.from({ length: size }, () => Array(size).fill(null));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const setModule = (r: number, c: number, dark: boolean, lock = true) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    grid[r][c] = dark;
    if (lock) reserved[r][c] = true;
  };

  const drawFinder = (r0: number, c0: number) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = r0 + r;
        const cc = c0 + c;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark =
          inOuter &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setModule(rr, cc, dark);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setModule(6, i, i % 2 === 0);
    setModule(i, 6, i % 2 === 0);
  }

  if (blockSpec.align.length >= 2) {
    for (const r of blockSpec.align) {
      for (const c of blockSpec.align) {
        if (reserved[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
            setModule(r + dr, c + dc, dark);
          }
        }
      }
    }
  }

  // Reserve format info & dark module
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = true;
      reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = true;
    reserved[size - 1 - i][8] = true;
  }
  setModule(size - 8, 8, true);

  // Place data bits (mask 0: (r + c) % 2 === 0)
  let bitIdx = 0;
  const totalBits = interleaved.length * 8;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const r = upward ? size - 1 - i : i;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (reserved[r][c]) continue;
        let bit = false;
        if (bitIdx < totalBits) {
          bit = ((interleaved[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx++;
        }
        grid[r][c] = (r + c) % 2 === 0 ? !bit : bit;
      }
    }
    upward = !upward;
  }

  // Write format info for ECC Level M (00) + Mask 0 (000) -> 00000 -> BCH = 101010000010010 (0x5412)
  const formatBits = 0x5412;
  const formatCoords1 = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const formatCoords2 = [
    [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8],
    [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1],
  ];
  for (let i = 0; i < 15; i++) {
    const dark = ((formatBits >> (14 - i)) & 1) === 1;
    const [r1, c1] = formatCoords1[i];
    const [r2, c2] = formatCoords2[i];
    grid[r1][c1] = dark;
    grid[r2][c2] = dark;
  }

  return grid.map((row) => row.map((cell) => Boolean(cell)));
}

export function qrMatrixToSvgPath(matrix: boolean[][]): string {
  const parts: string[] = [];
  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix[r].length; c++) {
      if (matrix[r][c]) parts.push(`M${c},${r}h1v1h-1z`);
    }
  }
  return parts.join("");
}
