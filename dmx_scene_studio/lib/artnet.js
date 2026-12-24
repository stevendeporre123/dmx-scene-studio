'use strict';
const dgram = require('node:dgram');
const os = require('node:os');
const { EventEmitter } = require('node:events');

const ID = Buffer.from('Art-Net\0', 'ascii');
const PORT = 6454;
const OP_POLL = 0x2000;
const OP_POLL_REPLY = 0x2100;
const OP_DMX = 0x5000;

/** Bouwt een ArtDmx-pakket. universe = 15-bit port address (net<<8 | subnet<<4 | universe). */
function buildDmx(universe, data, sequence) {
  const buf = Buffer.alloc(18 + data.length);
  ID.copy(buf, 0);
  buf.writeUInt16LE(OP_DMX, 8);
  buf.writeUInt16BE(14, 10); // protocolversie
  buf[12] = sequence;
  buf[13] = 0; // physical
  buf[14] = universe & 0xff;
  buf[15] = (universe >> 8) & 0x7f;
  buf.writeUInt16BE(data.length, 16);
  buf.set(data, 18);
  return buf;
}

function buildPoll() {
  const buf = Buffer.alloc(14);
  ID.copy(buf, 0);
  buf.writeUInt16LE(OP_POLL, 8);
  buf.writeUInt16BE(14, 10);
  return buf;
}

const cstr = (buf, start, len) => {
  const s = buf.subarray(start, start + len);
  const end = s.indexOf(0);
  return s.subarray(0, end < 0 ? len : end).toString('latin1').trim();
};

function parsePollReply(buf, from) {
  if (buf.length < 194 || !buf.subarray(0, 8).equals(ID) || buf.readUInt16LE(8) !== OP_POLL_REPLY) return null;
  const net = buf[18] & 0x7f;
  const sub = buf[19] & 0x0f;
  const universes = [];
  for (let i = 0; i < Math.min(4, buf.readUInt16BE(172)); i++) {
    if (buf[174 + i] & 0x80) universes.push((net << 8) | (sub << 4) | (buf[190 + i] & 0x0f));
  }
  return { ip: from, shortName: cstr(buf, 26, 18), longName: cstr(buf, 44, 64), universes };
}

function broadcastAddresses() {
  const out = new Set(['255.255.255.255']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const ip = i.address.split('.').map(Number);
      const mask = i.netmask.split('.').map(Number);
      out.add(ip.map((b, n) => (b & mask[n]) | (~mask[n] & 255)).join('.'));
    }
  }
  return [...out];
}

class ArtNet extends EventEmitter {
  constructor(log = console) {
    super();
    this.log = log;
    this.sequence = new Map();
    this.lastError = null;
  }

  async open() {
    try {
      this.socket = await this.#bind(PORT);
    } catch (err) {
      // Een andere Art-Net-app gebruikt de poort: sturen lukt nog, zoeken naar controllers niet altijd.
      this.log.warn(`UDP-poort ${PORT} is bezet (${err.code}), er wordt een andere poort gebruikt`);
      this.socket = await this.#bind(0);
    }
    this.socket.setBroadcast(true);
    this.socket.on('error', (err) => this.log.error(`Art-Net socket: ${err.message}`));
    this.socket.on('message', (msg, rinfo) => {
      const node = parsePollReply(msg, rinfo.address);
      if (node) this.emit('node', node);
    });
  }

  #bind(port) {
    return new Promise((resolve, reject) => {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.once('error', reject);
      s.bind(port, () => {
        s.off('error', reject);
        resolve(s);
      });
    });
  }

  send(host, universe, data) {
    if (!host || !this.socket) return;
    const seq = ((this.sequence.get(universe) ?? 0) % 255) + 1;
    this.sequence.set(universe, seq);
    this.socket.send(buildDmx(universe, data, seq), PORT, host, (err) => {
      const message = err ? err.message : null;
      if (message === this.lastError) return;
      this.lastError = message;
      if (err) this.log.error(`Art-Net naar ${host}: ${message}`);
      this.emit('status');
    });
  }

  /** Zoekt controllers met ArtPoll. */
  async discover(ms = 3000) {
    const found = new Map();
    const onNode = (n) => {
      const prev = found.get(n.ip);
      if (prev) n.universes = [...new Set([...prev.universes, ...n.universes])];
      found.set(n.ip, n);
    };
    this.on('node', onNode);
    for (const addr of broadcastAddresses()) {
      this.socket.send(buildPoll(), PORT, addr, () => {});
    }
    await new Promise((r) => setTimeout(r, ms));
    this.off('node', onNode);
    return [...found.values()];
  }

  close() {
    this.socket?.close();
    this.socket = null;
  }
}

module.exports = { ArtNet, buildDmx, buildPoll, parsePollReply, PORT };
