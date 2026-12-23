type Scope = {
  location: Pick<Location, "href" | "protocol" | "host">;
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
};

export function isLocal(address: string, page: Scope["location"]) {
  const url = new URL(address, page.href);
  if (url.protocol === "blob:" || url.protocol === "data:") return true;
  return url.protocol === page.protocol && url.host === page.host;
}

/**
 * The vision library sends usage statistics to its maker. A page policy does not reach into
 * workers, so everything that is not part of this app is refused here.
 */
export function goOffline(scope: Scope) {
  const { fetch, location } = scope;
  scope.fetch = (input, init) =>
    isLocal(input instanceof Request ? input.url : String(input), location)
      ? fetch.call(scope, input, { ...init, redirect: "error" })
      : Promise.reject(new TypeError("Blocked a request that leaves this device."));
  for (const name of ["XMLHttpRequest", "WebSocket", "EventSource", "WebTransport"]) {
    Reflect.deleteProperty(scope, name);
  }
}
