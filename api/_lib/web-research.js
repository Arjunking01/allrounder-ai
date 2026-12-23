import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { redactDeep } from '../../src/lib/agents/guardian.js';

const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_TEXT_BYTES = 16 * 1024;
const TIMEOUT_MS = 10_000;
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home'];

function ipv4Number(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return parts.reduce((value, part) => (value * 256) + part, 0) >>> 0;
}

function ipv4IsPublic(address) {
  const value = ipv4Number(address);
  if (value === null) return false;
  const blocked = [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
    ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
    ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
    ['224.0.0.0', 4], ['240.0.0.0', 4]
  ];
  return !blocked.some(([network, prefix]) => {
    const net = ipv4Number(network);
    const mask = (0xffffffff << (32 - prefix)) >>> 0;
    return (value & mask) === (net & mask);
  });
}

function ipv6Number(address) {
  const normalized = address.toLowerCase().split('%')[0];
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    const ipv4 = ipv4Number(normalized.slice(lastColon + 1));
    if (ipv4 === null) return null;
    const high = ((ipv4 >>> 16) & 0xffff).toString(16);
    const low = (ipv4 & 0xffff).toString(16);
    address = `${normalized.slice(0, lastColon + 1)}${high}:${low}`;
  } else {
    address = normalized;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const zeros = halves.length === 2 ? 8 - left.length - right.length : 0;
  const groups = [...left, ...Array(Math.max(zeros, 0)).fill('0'), ...right];
  if (groups.length !== 8 || groups.some(group => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n);
}

function ipv6IsPublic(address) {
  const value = ipv6Number(address);
  if (value === null) return false;
  const globalUnicastStart = 0x20000000000000000000000000000000n;
  const globalUnicastEnd = 0x40000000000000000000000000000000n;
  const special2001Start = 0x20010000000000000000000000000000n;
  const special2001End = 0x20010200000000000000000000000000n;
  const docsStart = 0x20010db8000000000000000000000000n;
  const docsEnd = 0x20010dc0000000000000000000000000n;
  const sixToFourStart = 0x20020000000000000000000000000000n;
  const sixToFourEnd = 0x20030000000000000000000000000000n;
  return value >= globalUnicastStart && value < globalUnicastEnd &&
    !(value >= docsStart && value < docsEnd) &&
    !(value >= special2001Start && value < special2001End) &&
    !(value >= sixToFourStart && value < sixToFourEnd);
}

export function isPublicResearchAddress(address) {
  const family = isIP(address);
  return family === 4 ? ipv4IsPublic(address) : family === 6 && ipv6IsPublic(address);
}

export function isBlockedResearchHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return !host || host === 'localhost' || BLOCKED_HOST_SUFFIXES.some(suffix => host.endsWith(suffix));
}

async function resolvePublicAddresses(hostname, lookup) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (isBlockedResearchHostname(host)) {
    throw new Error('Research URL host is not public.');
  }
  const family = isIP(host);
  const records = family ? [{ address: host, family }] : await lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some(record => !isPublicResearchAddress(record.address))) {
    throw new Error('Research URL resolves to a non-public address.');
  }
  return records;
}

export async function assertPublicResearchUrl(rawUrl, { lookup = dns.lookup } = {}) {
  const raw = String(rawUrl || '');
  if (raw.length > 2048) throw new Error('Research URL is too long.');
  let url;
  try { url = new URL(raw); }
  catch { throw new Error('A valid public http(s) URL is required.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) {
    throw new Error('Only credential-free http(s) URLs are allowed.');
  }
  let timer;
  const addresses = await Promise.race([
    resolvePublicAddresses(url.hostname, lookup),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Research request timed out.')), TIMEOUT_MS); })
  ]).finally(() => clearTimeout(timer));
  return { url, addresses };
}

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, entity) => {
    const key = entity.toLowerCase();
    if (key === 'amp') return '&';
    if (key === 'lt') return '<';
    if (key === 'gt') return '>';
    if (key === 'quot') return '"';
    if (key === 'apos') return "'";
    if (key === 'nbsp') return ' ';
    const number = key.startsWith('#x') ? Number.parseInt(key.slice(2), 16) : Number.parseInt(key.slice(1), 10);
    return Number.isInteger(number) && number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : ' ';
  });
}

function truncateUtf8(text, maxBytes) {
  let output = '';
  let bytes = 0;
  for (const character of text) {
    const characterBytes = Buffer.byteLength(character, 'utf8');
    if (bytes + characterBytes > maxBytes) break;
    output += character;
    bytes += characterBytes;
  }
  return output;
}

export function extractResearchText(body, contentType = '') {
  let text = String(body ?? '');
  if (/html/i.test(contentType) || /<\s*(?:html|body|main|article|title)\b/i.test(text)) {
    text = text
      .replace(/<(script|style|noscript|svg|iframe|form|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]*>/g, ' ');
  }
  const cleaned = decodeEntities(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return truncateUtf8(cleaned, MAX_TEXT_BYTES);
}

function requestOnce(url, addresses, timeoutMs) {
  const transport = url.protocol === 'https:' ? https : http;
  const addressIndex = { value: 0 };
  return new Promise((resolve, reject) => {
    let timer;
    const req = transport.request(url, {
      method: 'GET',
      headers: {
        accept: 'text/html,text/plain,application/xhtml+xml,application/json;q=0.8',
        'accept-encoding': 'identity',
        'user-agent': 'ALLROUNDER-ReadOnlyResearch/1.0'
      },
      lookup: (_hostname, options, callback) => {
        if (options?.all) return callback(null, addresses);
        const record = addresses[addressIndex.value++ % addresses.length];
        callback(null, record.address, record.family);
      }
    }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          req.destroy(new Error('Research response exceeds the size limit.'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        clearTimeout(timer);
        resolve({
          statusCode: response.statusCode || 0,
          headers: response.headers,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
      response.on('error', error => { clearTimeout(timer); reject(error); });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Research request timed out.')));
    timer = setTimeout(() => req.destroy(new Error('Research request timed out.')), timeoutMs);
    req.on('error', error => { clearTimeout(timer); reject(error); });
    req.end();
  });
}

export async function fetchResearchText(rawUrl, { lookup = dns.lookup, request = requestOnce } = {}) {
  const started = Date.now();
  const remaining = () => TIMEOUT_MS - (Date.now() - started);
  const raw = String(rawUrl || '');
  if (raw.length > 2048) throw new Error('Research URL is too long.');
  let url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) throw new Error('Only credential-free http(s) URLs are allowed.');

  for (let redirects = 0; redirects <= 3; redirects++) {
    const timeLeft = remaining();
    if (timeLeft <= 0) throw new Error('Research request timed out.');
    let dnsTimer;
    const validated = await Promise.race([
      assertPublicResearchUrl(url.toString(), { lookup }),
      new Promise((_, reject) => { dnsTimer = setTimeout(() => reject(new Error('Research request timed out.')), timeLeft); })
    ]).finally(() => clearTimeout(dnsTimer));
    url = validated.url;
    const response = await request(url, validated.addresses, Math.max(1, remaining()));
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      if (redirects === 3 || !response.headers.location) throw new Error('Research redirect limit exceeded.');
      try { url = new URL(response.headers.location, url); }
      catch { throw new Error('Research redirect URL is invalid.'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('Research redirect target is not allowed.');
      }
      continue;
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new Error(`Research site returned HTTP ${response.statusCode}.`);
    }
    const contentType = String(response.headers['content-type'] || '');
    if (!/^(text\/|application\/(?:json|xhtml\+xml))/i.test(contentType)) {
      throw new Error('Research site did not return a readable text page.');
    }
    return {
      url: String(redactDeep(url.origin)),
      status: response.statusCode,
      contentType: contentType.slice(0, 100),
      text: truncateUtf8(String(redactDeep(extractResearchText(response.body, contentType))), MAX_TEXT_BYTES)
    };
  }
  throw new Error('Research redirect limit exceeded.');
}
