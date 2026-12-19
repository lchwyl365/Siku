const zlib = require('zlib');

const ALG_DEFLATE = 'deflate';
const HEADER = Buffer.from([0x59, 0x53, 0x43, 0x01]); // YSC + version

function compress(buffer) {
  const deflated = zlib.deflateSync(buffer, { level: 9 });
  return {
    algorithm: ALG_DEFLATE,
    data: Buffer.concat([HEADER, Buffer.from([1]), deflated])
  };
}

function decompress(payload) {
  if (!Buffer.isBuffer(payload) || payload.length < 5) {
    throw new Error('CORRUPT');
  }
  if (!payload.subarray(0, 4).equals(HEADER)) {
    throw new Error('CORRUPT');
  }
  const alg = payload[4];
  const body = payload.subarray(5);
  if (alg === 1) {
    return zlib.inflateSync(body);
  }
  throw new Error('UNSUPPORTED_COMPRESSION');
}

module.exports = {
  ALG_DEFLATE,
  compress,
  decompress
};
