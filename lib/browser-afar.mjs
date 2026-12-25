// A page of the browser shown on another device. The images go straight there: this server only
// introduces them to each other, and each is told one address, the one the device already came by.
import { isIP } from 'node:net';
import { isTailscaleIPv4 } from './lan.mjs';
import { networkAddresses } from './remote-network.mjs';
import { HttpError } from './store.mjs';

/** The same description, reached through `address` and nowhere else. */
export function through(sdp, address) {
  if (typeof sdp !== 'string' || sdp.length > 65536) throw new HttpError(400, 'Invalid description.');
  if (isIP(address) !== 4) return sdp;
  let left = 16;
  return sdp
    .split('\r\n')
    .filter((line) => !line.startsWith('a=candidate') || (/ udp .* typ host/i.test(line) && left-- > 0))
    .map((line) => line.replace(/^(a=candidate:\S+ \d+ \S+ \d+ )\S+ /, `$1${address} `))
    .join('\r\n');
}
/** Where this PC and the device are for each other. The gateway says it, never the device. */
export function addresses(headers, interfaces) {
  const device = headers['x-prime-lan-client'];
  if (!device) return {};
  // Behind Tailscale Serve, the gateway only listens to this PC.
  const here = headers['x-prime-lan-host'] || (isTailscaleIPv4(device) && networkAddresses(interfaces).tailscale[0]?.address);
  return { here, device };
}
export function afarSize({ w, h, dpr }) {
  const within = (n, min, max) => typeof n === 'number' && n >= min && n <= max;
  if (!within(w, 200, 4000) || !within(h, 200, 4000) || !within(dpr, 1, 4)) throw new HttpError(400, 'Invalid size.');
  return { w: Math.round(w), h: Math.round(h), dpr };
}
