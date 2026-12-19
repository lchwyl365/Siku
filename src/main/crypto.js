const crypto = require('crypto');

const MAGIC = Buffer.from('YS01');
const VERSION = 1;
const ALG_PBKDF2 = 'pbkdf2-sha256';
const DEFAULT_ITERATIONS = 600000;
const KEY_LEN = 32;
const IV_LEN = 12;
const TAG_LEN = 16;
const SALT_LEN = 16;

function iterations() {
  if (process.env.YUNSHEN_TEST === '1') {
    return 2000;
  }
  return DEFAULT_ITERATIONS;
}

function randomBytes(n) {
  return crypto.randomBytes(n);
}

function deriveKey(password, salt, iter) {
  return crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), salt, iter, KEY_LEN, 'sha256');
}

function encryptAesGcm(key, plaintext, aad) {
  const iv = randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { iv, tag, ciphertext };
}

function decryptAesGcm(key, iv, tag, ciphertext, aad) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function packBlob(iv, tag, ciphertext) {
  return Buffer.concat([MAGIC, Buffer.from([VERSION]), iv, tag, ciphertext]);
}

function unpackBlob(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < MAGIC.length + 1 + IV_LEN + TAG_LEN) {
    throw new Error('CORRUPT');
  }
  if (!buf.subarray(0, 4).equals(MAGIC)) {
    throw new Error('CORRUPT');
  }
  if (buf[4] !== VERSION) {
    throw new Error('CORRUPT');
  }
  const iv = buf.subarray(5, 5 + IV_LEN);
  const tag = buf.subarray(5 + IV_LEN, 5 + IV_LEN + TAG_LEN);
  const ciphertext = buf.subarray(5 + IV_LEN + TAG_LEN);
  return { iv, tag, ciphertext };
}

function encryptBuffer(key, plaintext, aad) {
  const { iv, tag, ciphertext } = encryptAesGcm(key, plaintext, aad);
  return packBlob(iv, tag, ciphertext);
}

function decryptBuffer(key, blob, aad) {
  const { iv, tag, ciphertext } = unpackBlob(blob);
  return decryptAesGcm(key, iv, tag, ciphertext, aad);
}

function wrapMasterKey(password, masterKey, salt, iter) {
  const kek = deriveKey(password, salt, iter);
  try {
    const wrapped = encryptAesGcm(kek, masterKey, Buffer.from('yunshen-wrap'));
    return {
      iv: wrapped.iv.toString('base64'),
      tag: wrapped.tag.toString('base64'),
      data: wrapped.ciphertext.toString('base64')
    };
  } finally {
    kek.fill(0);
  }
}

function unwrapMasterKey(password, meta) {
  const salt = Buffer.from(meta.salt, 'base64');
  const kek = deriveKey(password, salt, meta.iterations);
  try {
    const masterKey = decryptAesGcm(
      kek,
      Buffer.from(meta.wrappedKey.iv, 'base64'),
      Buffer.from(meta.wrappedKey.tag, 'base64'),
      Buffer.from(meta.wrappedKey.data, 'base64'),
      Buffer.from('yunshen-wrap')
    );
    if (masterKey.length !== KEY_LEN) {
      throw new Error('CORRUPT');
    }
    return masterKey;
  } catch (err) {
    if (err && err.message === 'CORRUPT') throw err;
    const fail = new Error('BAD_PASSWORD');
    fail.code = 'BAD_PASSWORD';
    throw fail;
  } finally {
    kek.fill(0);
  }
}

function createVaultMeta(password) {
  const salt = randomBytes(SALT_LEN);
  const masterKey = randomBytes(KEY_LEN);
  const iter = iterations();
  const wrappedKey = wrapMasterKey(password, masterKey, salt, iter);
  const meta = {
    version: 1,
    kdf: ALG_PBKDF2,
    cipher: 'aes-256-gcm',
    compression: 'deflate',
    iterations: iter,
    salt: salt.toString('base64'),
    wrappedKey
  };
  return { meta, masterKey };
}

function rewrapMeta(meta, masterKey, newPassword) {
  const salt = randomBytes(SALT_LEN);
  const iter = iterations();
  return {
    ...meta,
    iterations: iter,
    salt: salt.toString('base64'),
    wrappedKey: wrapMasterKey(newPassword, masterKey, salt, iter)
  };
}

function zero(buf) {
  if (Buffer.isBuffer(buf)) buf.fill(0);
}

module.exports = {
  ALG_PBKDF2,
  DEFAULT_ITERATIONS,
  iterations,
  deriveKey,
  encryptBuffer,
  decryptBuffer,
  createVaultMeta,
  unwrapMasterKey,
  rewrapMeta,
  zero,
  randomBytes
};
