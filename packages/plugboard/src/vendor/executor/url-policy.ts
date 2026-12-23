/*!
 * Vendored from Executor (https://github.com/UsefulSoftwareCo/executor),
 * packages/utils/src/url-policy.ts at commit ae95dcc.
 * Changes: kept only the pure functions. Removed the Effect imports, the `LoopbackOrigin`
 * and `HttpOrigin` schemas, `urlPolicyConfig` and `HostEgress`; `UrlPolicy` is a plain
 * interface whose `allowedHttpOrigins` are strings instead of branded `HttpOrigin` values.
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

import ipaddr from "ipaddr.js";

export const isLoopbackHostname = (hostname: string): boolean => {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    /^127(?:\.(?:\d{1,2}|1\d\d|2[0-4]\d|25[0-5])){3}$/.test(host)
  );
};

export interface UrlPolicy {
  readonly allowLoopbackHttp: boolean;
  readonly allowedHttpOrigins: readonly string[];
}

export const defaultUrlPolicy: UrlPolicy = { allowLoopbackHttp: true, allowedHttpOrigins: [] };
export const httpsOnlyUrlPolicy: UrlPolicy = { allowLoopbackHttp: false, allowedHttpOrigins: [] };

export const parseEndpoint = (value: string, policy: UrlPolicy): URL | undefined => {
  const url = URL.parse(value);
  if (url === null || url.username || url.password || url.href.includes("#")) return undefined;
  if (
    url.protocol === "https:" ||
    (url.protocol === "http:" &&
      ((policy.allowLoopbackHttp && isLoopbackHostname(url.hostname)) ||
        policy.allowedHttpOrigins.some((origin) => origin === url.origin)))
  )
    return url;
  return undefined;
};

const unwrap = (address: ipaddr.IPv4 | ipaddr.IPv6) =>
  "isIPv4MappedAddress" in address && address.isIPv4MappedAddress()
    ? address.toIPv4Address()
    : address;

export const isPublicAddress = (value: string): boolean =>
  ipaddr.isValid(value) && unwrap(ipaddr.parse(value)).range() === "unicast";

export const isLoopbackAddress = (value: string): boolean =>
  ipaddr.isValid(value) && unwrap(ipaddr.parse(value)).range() === "loopback";

const internalSuffixes = [".internal", ".local", ".localdomain", ".lan", ".home.arpa"];

const addressLiteral = (host: string) =>
  host.startsWith("[") && host.endsWith("]") ? (host.slice(1, -1).split("%")[0] ?? "") : host;

export const isPrivateHostname = (hostname: string): boolean => {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "") return true;
  const literal = addressLiteral(host);
  if (ipaddr.isValid(literal)) return !isPublicAddress(literal);
  if (host.startsWith("[")) return true;
  if (isLoopbackHostname(host)) return true;
  if (!host.includes(".")) return true;
  return internalSuffixes.some((suffix) => host.endsWith(suffix));
};

export const parseDestination = (value: string, policy: UrlPolicy): URL | undefined => {
  const url = parseEndpoint(value, policy);
  if (url === undefined) return undefined;
  if (!isPrivateHostname(url.hostname)) return url;
  if (policy.allowLoopbackHttp && isLoopbackHostname(url.hostname)) return url;
  return policy.allowedHttpOrigins.some((origin) => origin === url.origin) ? url : undefined;
};

export const redirectDestination = (
  location: string,
  from: URL | string,
  policy: UrlPolicy,
): URL | undefined => {
  const resolved = URL.parse(location, from);
  return resolved === null ? undefined : parseDestination(resolved.href, policy);
};

const urlsInText = /\b[a-z][a-z0-9+.-]*:\/\/\S+/giu;
const trailingPunctuation = /[.,;:!?)\]}"'`>]+$/u;

const urlWithoutSecrets = (candidate: string) => {
  const url = URL.parse(candidate);
  if (url !== null && !/[^/]@/u.test(url.pathname)) {
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href;
  }
  const authority = candidate.indexOf("://") + 3;
  const at = candidate.lastIndexOf("@");
  const rest = at >= authority ? candidate.slice(at + 1) : candidate.slice(authority);
  return candidate.slice(0, authority) + rest.replace(/[?#].*$/su, "");
};

export const withoutUrlSecrets = (text: string) =>
  text.replace(urlsInText, (found) => {
    const trailing = trailingPunctuation.exec(found)?.[0] ?? "";
    return urlWithoutSecrets(found.slice(0, found.length - trailing.length)) + trailing;
  });
