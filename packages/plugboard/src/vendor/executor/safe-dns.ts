/*!
 * Vendored from Executor (https://github.com/UsefulSoftwareCo/executor),
 * packages/utils/src/safe-dns.ts at commit ae95dcc.
 * Changes: Biome sorted the names in the node:dns import; ./url-policy.ts is the vendored copy.
 *
 * MIT License
 *
 * Copyright (c) 2026 Rhys Sullivan
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import { type LookupAddress, type LookupAllOptions, lookup as systemLookup } from "node:dns";
import type { LookupFunction } from "node:net";
import { isLoopbackAddress, isPublicAddress, type UrlPolicy } from "./url-policy.ts";

export type AddressLookup = (
  hostname: string,
  options: LookupAllOptions,
  callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

export class DestinationRefused extends Error {
  constructor(hostname: string) {
    super(`${hostname} resolves to an address this deployment may not reach`);
    this.name = "DestinationRefused";
  }
}

const exempt = (hostname: string, policy: UrlPolicy) =>
  policy.allowedHttpOrigins.some((origin) => URL.parse(origin)?.hostname === hostname);

const permitted = (address: string, policy: UrlPolicy) =>
  isPublicAddress(address) || (policy.allowLoopbackHttp && isLoopbackAddress(address));

export const safeLookup =
  (policy: UrlPolicy, resolve: AddressLookup = systemLookup): LookupFunction =>
  (hostname, options, callback) => {
    const host = hostname.toLowerCase().replace(/\.$/, "");
    resolve(hostname, { ...options, all: true as const }, (error, addresses) => {
      if (error !== null) return callback(error, []);
      if (!exempt(host, policy) && !addresses.every((entry) => permitted(entry.address, policy)))
        return callback(new DestinationRefused(host), []);
      const [first] = addresses;
      if (first === undefined) return callback(new DestinationRefused(host), []);
      return options.all === true
        ? callback(null, addresses)
        : callback(null, first.address, first.family);
    });
  };
