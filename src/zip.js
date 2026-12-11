import zlib from 'node:zlib';
import { fail } from './http.js';

// Read the central directory, including archives written with data descriptors. Names are
// used only for matching; callers choose the destination from trusted contest/account records.
export function zipEntries(bytes) {
  const invalid = () => fail(400, 'ZIP 目录或文件数据损坏');
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) {
    if (bytes.readUInt32LE(end) === 0x06054b50 && end + 22 + bytes.readUInt16LE(end + 20) === bytes.length) break;
  }
  if (end < Math.max(0, bytes.length - 65557)) invalid();
  const count = bytes.readUInt16LE(end + 10), start = bytes.readUInt32LE(end + 16);
  if (bytes.readUInt32LE(end + 4) || bytes.readUInt16LE(end + 8) !== count || count > 20000 ||
    start + bytes.readUInt32LE(end + 12) !== end) fail(400, '不支持分卷、ZIP64 或超过 20000 项的代码包');
  const entries = [], utf8 = new TextDecoder('utf-8', { fatal: true }), gbk = new TextDecoder('gb18030');
  let pos = start, total = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || bytes.readUInt32LE(pos) !== 0x02014b50) invalid();
    const flags = bytes.readUInt16LE(pos + 8), method = bytes.readUInt16LE(pos + 10), crc = bytes.readUInt32LE(pos + 16);
    const packed = bytes.readUInt32LE(pos + 20), size = bytes.readUInt32LE(pos + 24), nameLen = bytes.readUInt16LE(pos + 28);
    const extra = bytes.readUInt16LE(pos + 30), comment = bytes.readUInt16LE(pos + 32), at = bytes.readUInt32LE(pos + 42);
    const mode = bytes.readUInt32LE(pos + 38) >>> 16;
    if (pos + 46 + nameLen + extra + comment > end || at + 30 > start || bytes.readUInt32LE(at) !== 0x04034b50) invalid();
    if ((mode & 0xf000) === 0xa000 || flags & 1 || ![0, 8].includes(method)) fail(400, '代码包须为未加密的普通 ZIP（存储或 Deflate），不能包含符号链接');
    total += size;
    if (total > (128 << 20)) fail(413, 'ZIP 解压后不能超过 128 MiB');
    const raw = bytes.subarray(pos + 46, pos + 46 + nameLen);
    let name;
    try { name = utf8.decode(raw); } catch { if (flags & 0x800) invalid(); name = gbk.decode(raw); }
    name = name.replaceAll('\\', '/').replace(/^(\.\/)+/, '');
    if (name && (name.length > 1024 || name.split('/').length > 32 || name.startsWith('/') || /^[A-Za-z]:/.test(name) || /[\x00-\x1f]/.test(name) || name.split('/').some(s => s === '..' || s === '.')))
      fail(400, 'ZIP 包含无效路径');
    const begin = at + 30 + bytes.readUInt16LE(at + 26) + bytes.readUInt16LE(at + 28);
    if (begin + packed > start) invalid();
    const clock = bytes.readUInt16LE(pos + 12), date = bytes.readUInt16LE(pos + 14);
    const mtime = new Date(1980 + (date >> 9), ((date >> 5) & 15) - 1, date & 31, clock >> 11, (clock >> 5) & 63, (clock & 31) * 2).getTime();
    if (name) entries.push({ name, size, mtime, read() {
      const compressed = bytes.subarray(begin, begin + packed);
      let data;
      try { data = method === 0 ? compressed : zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(1, size) }); } catch { invalid(); }
      if (data.length !== size || zlib.crc32(data) !== crc) invalid();
      return data;
    } });
    pos += 46 + nameLen + extra + comment;
  }
  if (pos !== end) invalid();
  return entries;
}

function dosTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const date = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

// Minimal zip writer: entries = [{ name, data: Buffer, mtime?: Date }], UTF-8 names, deflate.
export function createZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const raw = e.data;
    const deflated = zlib.deflateRawSync(raw);
    const useDeflate = deflated.length < raw.length;
    const body = useDeflate ? deflated : raw;
    const crc = zlib.crc32(raw);
    const { time, date } = dosTime(e.mtime || new Date());

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(useDeflate ? 8 : 0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(useDeflate ? 8 : 0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    if (e.name.endsWith('/')) central.writeUInt32LE(0x10, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const centralSize = centrals.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}
